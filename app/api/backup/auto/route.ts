import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";
import { denyUnlessBoss } from "@/lib/auth";
import { formatDate } from "@/lib/formatDate";
import JSZip from "jszip";
import BackupLog from "@/models/BackupLog";
import { uploadFileToGoogleDrive } from "@/lib/googleDrive";
import { isEmailBackupConfigured, sendBackupEmail } from "@/lib/email";

// Fetching every collection + zipping + emailing routinely runs past Vercel's
// default 10s function timeout, which was silently killing the automatic
// (site-visit-triggered) backup before it could write a BackupLog entry —
// only a manual re-run that happened to land under 10s would succeed. 60s is
// the max configurable on the Hobby plan; raise further if on Pro and still
// timing out as the database grows.
export const maxDuration = 60;

const MAX_EMAIL_ATTACHMENT_BYTES = 20 * 1024 * 1024; // stay under Gmail's ~25MB message ceiling

// A run still IN_PROGRESS after this long was cut off by the function timeout
// (maxDuration), so the next visit may take over.
const STALE_RUN_MS = 10 * 60 * 1000;

export async function GET(req: Request) {
  try {
    const denied = await denyUnlessBoss(req);
    if (denied) return denied;

    if (mongoose.connection.readyState !== 1 && process.env.MONGODB_URI) {
      await mongoose.connect(process.env.MONGODB_URI, MONGOOSE_OPTS);
    }

    const todayDate = new Date().toISOString().split("T")[0];

    // Check if backup already completed today
    const existingLog = await BackupLog.findOne({ date: todayDate, status: "SUCCESS" });

    // Fetch latest 10 logs for status display
    const recentLogs = await BackupLog.find().sort({ timestamp: -1 }).limit(10).lean();

    return NextResponse.json({
      success: true,
      todayBackupCompleted: !!existingLog,
      todayLog: existingLog || null,
      history: recentLogs,
      driveConfigured: !!(process.env.GOOGLE_DRIVE_CLIENT_EMAIL && process.env.GOOGLE_DRIVE_PRIVATE_KEY),
      emailConfigured: isEmailBackupConfigured(),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  let claimed = false;
  try {
    if (mongoose.connection.readyState !== 1) {
      if (process.env.MONGODB_URI) {
        await mongoose.connect(process.env.MONGODB_URI, MONGOOSE_OPTS);
      } else {
        return NextResponse.json({ error: "MONGODB_URI missing" }, { status: 500 });
      }
    }

    const todayDate = new Date().toISOString().split("T")[0];

    // Check if backup already ran successfully today
    const existingLog = await BackupLog.findOne({ date: todayDate, status: "SUCCESS" });

    let forceRun = false;
    try {
      const body = await req.json();
      forceRun = !!body?.force;
    } catch {
      // Body empty or invalid JSON, ignore
    }

    // The once-a-day run is triggered by any logged-in user's visit; forcing
    // an extra one is for the boss only.
    if (forceRun) {
      const denied = await denyUnlessBoss(req);
      if (denied) return denied;
    }

    if (existingLog && !forceRun) {
      return NextResponse.json({
        skipped: true,
        message: `Backup already created and saved for today (${todayDate}).`,
        log: existingLog,
      });
    }

    // Claim today's run atomically: only one visitor gets it. Everyone else
    // (many staff logging in at once) skips. A FAILED or timed-out run may be
    // taken over; a SUCCESS only by a boss's forced run.
    const takeable: any[] = [{ status: "FAILED" }, { status: "IN_PROGRESS", timestamp: { $lt: new Date(Date.now() - STALE_RUN_MS) } }];
    if (forceRun) takeable.push({ status: "SUCCESS" });
    let claim: any = null;
    try {
      claim = await BackupLog.findOneAndUpdate(
        { date: todayDate, $or: takeable },
        { status: "IN_PROGRESS", timestamp: new Date(), error: null },
        { upsert: true, new: true }
      );
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
    }
    if (!claim) {
      // The date index is unique: a duplicate-key error means today's entry
      // exists and is not takeable (another run is in progress, or done).
      return NextResponse.json({ skipped: true, message: `Backup for ${todayDate} is already running or done.` });
    }
    claimed = true;
    // Mail at most once a day: a run that mailed and then timed out must not
    // mail again on the next visit. A boss's forced run always mails.
    const emailAlreadySent = !!claim.emailSentAt && !forceRun;

    const db = mongoose.connection.db;
    if (!db) {
      throw new Error("Database instance unavailable");
    }

    // 1. Fetch data collections from MongoDB
    const collectionsList = await db.listCollections().toArray();
    const backupData: Record<string, any[]> = {};
    let totalRecordsCount = 0;
    let collectionsCount = 0;

    // A few collections at a time - one by one was slow enough to hit the timeout.
    const names = collectionsList.map((c) => c.name).filter((n) => !n.startsWith("system."));
    for (let i = 0; i < names.length; i += 4) {
      await Promise.all(names.slice(i, i + 4).map(async (name) => {
        const documents = await db.collection(name).find({}).toArray();
        backupData[name] = documents;
        totalRecordsCount += documents.length;
        collectionsCount += 1;
      }));
    }

    // 2. Build ZIP File Buffer using JSZip
    const zip = new JSZip();
    const folderName = `${db.databaseName}_backup_${todayDate}`;
    const backupFolder = zip.folder(folderName);

    if (!backupFolder) throw new Error("Failed to create ZIP container");

    Object.keys(backupData).forEach((colName) => {
      backupFolder.file(`${colName}.json`, JSON.stringify(backupData[colName], null, 2));
    });

    const zipBuffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const fileName = `${folderName}.zip`;

    // 3. Deliver the backup via every configured channel (Gmail email / Cloudflare R2 / Google Drive)
    let driveFileId = "";
    const channelMessages: string[] = [];
    let anyChannelConfigured = false;
    let anyChannelSucceeded = false;

    // Email and the cloud upload run side by side to stay inside maxDuration.
    const emailJob = (async () => {
    if (isEmailBackupConfigured()) {
      anyChannelConfigured = true;
      if (emailAlreadySent) {
        channelMessages.push("Email already sent today.");
        anyChannelSucceeded = true;
      } else if (zipBuffer.length > MAX_EMAIL_ATTACHMENT_BYTES) {
        channelMessages.push(
          `Email skipped — backup is ${(zipBuffer.length / (1024 * 1024)).toFixed(1)}MB, over Gmail's attachment limit.`
        );
      } else {
        try {
          await sendBackupEmail(zipBuffer, fileName, {
            collectionsCount,
            recordsCount: totalRecordsCount,
            dateLabel: formatDate(todayDate),
          });
          await BackupLog.updateOne({ date: todayDate }, { emailSentAt: new Date() });
          channelMessages.push("Emailed to Gmail successfully.");
          anyChannelSucceeded = true;
        } catch (emailError: any) {
          console.error("❌ Backup Email Error:", emailError);
          channelMessages.push(`Email failed: ${emailError.message}`);
        }
      }
    }
    })();

    const uploadJob = (async () => {

    if (process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY) {
      anyChannelConfigured = true;
      try {
        const { uploadFileToR2 } = await import("@/lib/cloudflareR2");
        await uploadFileToR2(zipBuffer, fileName);
        channelMessages.push("Uploaded to Cloudflare R2.");
        anyChannelSucceeded = true;
      } catch (r2Error: any) {
        console.error("❌ Cloudflare R2 Upload Error:", r2Error);
        channelMessages.push(`Cloudflare R2 upload failed: ${r2Error.message}`);
      }
    } else if (process.env.GOOGLE_DRIVE_CLIENT_EMAIL && process.env.GOOGLE_DRIVE_PRIVATE_KEY) {
      anyChannelConfigured = true;
      try {
        const driveResponse = await uploadFileToGoogleDrive(zipBuffer, fileName);
        driveFileId = driveResponse.id || "";
        channelMessages.push("Uploaded to Google Drive.");
        anyChannelSucceeded = true;
      } catch (uploadError: any) {
        console.error("❌ Google Drive Upload Error:", uploadError);
        channelMessages.push(`Google Drive upload failed: ${uploadError.message}`);
      }
    }

    })();
    await Promise.all([emailJob, uploadJob]);

    if (!anyChannelConfigured) {
      channelMessages.push("Backup compiled locally but no delivery channel (Gmail/R2/Drive) is configured in .env.local.");
    }

    const uploadStatus: "SUCCESS" | "FAILED" = anyChannelConfigured && !anyChannelSucceeded ? "FAILED" : "SUCCESS";
    const errorMessage = channelMessages.join(" ");

    // 4. Update BackupLog record
    const updatedLog = await BackupLog.findOneAndUpdate(
      { date: todayDate },
      {
        status: uploadStatus,
        fileName: fileName,
        fileId: driveFileId,
        fileSize: zipBuffer.length,
        collectionsCount,
        recordsCount: totalRecordsCount,
        timestamp: new Date(),
        error: errorMessage || undefined,
        triggeredBy: "AUTO_SITE_ACCESS",
      },
      { new: true }
    );

    if (uploadStatus === "FAILED") {
      return NextResponse.json(
        {
          success: false,
          error: errorMessage,
          log: updatedLog,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: errorMessage || `Auto backup completed successfully and uploaded to Google Drive.`,
      log: updatedLog,
    });
  } catch (error: any) {
    console.error("❌ Auto Backup Route Execution Error:", error);

    if (claimed) {
      const todayDate = new Date().toISOString().split("T")[0];
      await BackupLog.findOneAndUpdate(
        { date: todayDate },
        { status: "FAILED", error: error.message || "Unknown backup error", timestamp: new Date() },
        { upsert: true }
      ).catch(() => {});
    }

    return NextResponse.json(
      { error: error.message || "Auto backup failed" },
      { status: 500 }
    );
  }
}
