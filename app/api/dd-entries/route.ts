import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";
import clientPromise from "@/lib/mongodb";
import DDEntry, { DD_PURPOSES } from "@/models/DDEntry";
import FirmBankAccount from "@/models/FirmBankAccount";
import Seller from "@/models/Seller";
import { liveBidResults, tenderStatusFromBidSummary } from "@/lib/gemBids/ddTenderSync";

async function connectMongoose() {
  await clientPromise;
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI as string, MONGOOSE_OPTS);
  }
}

// GET /api/dd-entries?firmCode=&bankAccountId=&status=&tenderStatus=&from=&to=
export async function GET(req: Request) {
  try {
    await connectMongoose();
    const { searchParams } = new URL(req.url);
    const firmCode = (searchParams.get("firmCode") || "").trim().toUpperCase();
    const bankAccountId = searchParams.get("bankAccountId");
    const status = searchParams.get("status");
    const tenderStatus = searchParams.get("tenderStatus");
    const from = searchParams.get("from");
    const to = searchParams.get("to");

    const filter: any = {};
    if (bankAccountId) {
      filter.firmBankAccount = bankAccountId;
    } else if (firmCode) {
      const accountIds = (await FirmBankAccount.find({ firmCode }).select("_id").lean()).map((a: any) => a._id);
      filter.firmBankAccount = { $in: accountIds };
    }
    if (status) filter.status = status;
    if (tenderStatus) filter.tenderStatus = tenderStatus;
    if (from || to) {
      filter.ddDate = {};
      if (from) filter.ddDate.$gte = new Date(`${from}T00:00:00`);
      if (to) filter.ddDate.$lte = new Date(`${to}T23:59:59`);
    }

    const entries = await DDEntry.find(filter)
      .populate("firmBankAccount")
      .populate("seller", "instituteName")
      .sort({ ddDate: -1, createdAt: -1 })
      .lean();

    // Show the Result exactly as Bid Summary has it now (falls back to the DD's own copy).
    try {
      const live = await liveBidResults((await clientPromise).db("dev_oms_db"), entries as any[]);
      for (const e of entries as any[]) {
        const r = live[String(e._id)];
        if (r !== undefined) e.bidResult = r;
      }
    } catch (e) {
      console.error("DD live Bid Summary result failed:", e);
    }
    return NextResponse.json(entries);
  } catch (error: any) {
    console.error("DD entries GET error:", error);
    return NextResponse.json({ error: error.message || "Failed to load DD entries" }, { status: 500 });
  }
}

// POST /api/dd-entries — create a new DD entry (from OCR-prefilled or manual data).
// Always starts at status="issued" - the lifecycle only advances via PUT.
export async function POST(req: Request) {
  try {
    await connectMongoose();
    const body = await req.json();
    const {
      ddNumber, ddDate, amount, payeeName, firmBankAccount, seller,
      tenderReference, purpose, scannedDocumentUrl, issuanceCharge, notes, createdBy,
    } = body;

    if (!ddNumber || !ddDate || amount === undefined || amount === null || !payeeName || !firmBankAccount || !tenderReference) {
      return NextResponse.json(
        { error: "ddNumber, ddDate, amount, payeeName, firmBankAccount and tenderReference are required." },
        { status: 400 }
      );
    }
    if (purpose && !DD_PURPOSES.includes(purpose)) {
      return NextResponse.json({ error: `purpose must be one of: ${DD_PURPOSES.join(", ")}` }, { status: 400 });
    }
    const bankAccount = await FirmBankAccount.findById(firmBankAccount);
    if (!bankAccount) {
      return NextResponse.json({ error: "firmBankAccount not found." }, { status: 404 });
    }
    if (seller) {
      const institute = await Seller.findById(seller);
      if (!institute) {
        return NextResponse.json({ error: "seller (institute) not found." }, { status: 404 });
      }
    }

    const entry = await DDEntry.create({
      ddNumber: String(ddNumber).trim(),
      ddDate: new Date(ddDate),
      amount: Number(amount),
      payeeName: String(payeeName).trim(),
      firmBankAccount,
      seller: seller || null,
      tenderReference: String(tenderReference).trim(),
      purpose: purpose || "EMD",
      scannedDocumentUrl: scannedDocumentUrl || "",
      issuanceCharge: Number(issuanceCharge) || 0,
      notes: notes || "",
      createdBy: createdBy || "",
      status: "issued",
      tenderStatus: "ongoing",
    });

    // Bid Summary already has a Result for this bid + firm -> start with the same Tender Status.
    try {
      const fromBid = await tenderStatusFromBidSummary((await clientPromise).db("dev_oms_db"), entry.tenderReference, entry.firmBankAccount);
      if (fromBid) {
        entry.tenderStatus = fromBid.tenderStatus;
        entry.bidResult = fromBid.bidResult;
        await entry.save();
      }
    } catch (e) {
      console.error("DD tender status from Bid Summary failed:", e);
    }

    return NextResponse.json(entry, { status: 201 });
  } catch (error: any) {
    console.error("DD entries POST error:", error);
    return NextResponse.json({ error: error.message || "Failed to create DD entry" }, { status: 500 });
  }
}
