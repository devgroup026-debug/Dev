import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import { getSessionUser, loginRequired } from "@/lib/auth";

// The user is always the logged-in one (cookie). A name sent by the browser is
// ignored, so nobody can read or send messages as someone else.

// GET: Fetch direct messages for a user
export async function GET(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db();
    const me = await getSessionUser(req);
    if (!me) return loginRequired();

    const dms = await db.collection("direct_messages")
      .find({
        $or: [
          { sender: me.username },
          { recipient: me.username }
        ]
      })
      .sort({ createdAt: 1 })
      .toArray();

    return NextResponse.json(dms);
  } catch (error: any) {
    console.error("GET DMs error:", error);
    return NextResponse.json({ error: "Failed to fetch direct messages" }, { status: 500 });
  }
}

// POST: Send a direct message
export async function POST(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db();
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const { recipient, message } = await req.json();

    if (typeof recipient !== "string" || typeof message !== "string" || !recipient.trim() || !message.trim()) {
      return NextResponse.json({ error: "Recipient and message are required" }, { status: 400 });
    }

    const newDm = {
      sender: me.username,
      recipient: recipient.trim(),
      message: message.trim(),
      createdAt: new Date(),
      read: false
    };

    await db.collection("direct_messages").insertOne(newDm);

    return NextResponse.json({ success: true, message: newDm }, { status: 201 });
  } catch (error: any) {
    console.error("POST DM error:", error);
    return NextResponse.json({ error: "Failed to send message" }, { status: 500 });
  }
}

// PATCH: Mark messages from a specific sender to recipient as read
export async function PATCH(req: Request) {
  try {
    const client = await clientPromise;
    const db = client.db();
    const me = await getSessionUser(req);
    if (!me) return loginRequired();
    const { sender } = await req.json();

    if (typeof sender !== "string" || !sender.trim()) {
      return NextResponse.json({ error: "Sender is required" }, { status: 400 });
    }

    await db.collection("direct_messages").updateMany(
      { sender: sender.trim(), recipient: me.username, read: false },
      { $set: { read: true } }
    );

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("PATCH DM error:", error);
    return NextResponse.json({ error: "Failed to mark messages as read" }, { status: 500 });
  }
}
