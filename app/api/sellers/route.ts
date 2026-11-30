import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import Seller from "@/models/Seller";
import mongoose from "mongoose";
import dbConnect from "@/lib/dbConnect";

async function connectDB() {
  await clientPromise;
  await dbConnect();
}

/**
 * GET: Fetch all sellers for the table
 */
// Optional narrowing params (no params = full list, unchanged for every
// existing caller):
//   ?search=<text>&limit=20 - institute picker search-as-you-type (name only)
//   ?ids=<id>,<id>          - specific sellers (e.g. the one on an order being edited)
export async function GET(req: Request) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const ids = (searchParams.get("ids") || "").split(",").map(x => x.trim()).filter(x => mongoose.Types.ObjectId.isValid(x));

    if (ids.length || searchParams.has("search")) {
      const rx = (searchParams.get("search") || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const limitParam = parseInt(searchParams.get("limit") || "", 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 20;
      const found = ids.length
        ? await Seller.find({ _id: { $in: ids } }, { instituteName: 1 }).lean()
        : await Seller.find({ instituteName: { $regex: rx, $options: "i" } }, { instituteName: 1 })
            .sort({ instituteName: 1 }).limit(limit).lean();
      return NextResponse.json(found || [], { status: 200 });
    }

    // Exclude bulky self-learning history arrays to keep UI dropdown fetch lightweight
    const sellers = await Seller.find(
      {},
      { aliasMeta: 0, negativeKeywords: 0, deductionProfile: 0, clusterProfile: 0 }
    ).sort({ createdAt: -1 }).lean();
    
    // Always return an array, even if empty, to prevent frontend .map() crashes
    return NextResponse.json(sellers || [], { status: 200 });
  } catch (error: any) {
    // Logging the actual error to your terminal helps you find the root cause
    console.error("Sellers Fetch Error:", error.message);
    
    return NextResponse.json(
      { error: "Failed to fetch sellers", details: error.message }, 
      { status: 500 }
    );
  }
}

/**
 * POST: Create a new seller OR Update an existing one
 */
export async function POST(req: Request) {
  try {
    await connectDB();
    const data = await req.json();

    // 1. Validation: Ensure required fields exist
    if (!data.instituteName) {
      return NextResponse.json({ error: "Institute Name is required" }, { status: 400 });
    }

    // Parse statementDescriptionName as array of trimmed non-empty strings
    let descNames: string[] = [];
    if (Array.isArray(data.statementDescriptionName)) {
      descNames = data.statementDescriptionName.map((s: any) => String(s).trim()).filter(Boolean);
    } else if (typeof data.statementDescriptionName === "string" && data.statementDescriptionName.trim()) {
      descNames = data.statementDescriptionName.split(",").map((s: string) => s.trim()).filter(Boolean);
    }

    // 2. Prepare Data (Cleaning nulls/undefined to empty strings)
    const sellerData = {
      instituteName: data.instituteName.trim(),
      buyerName: data.buyerName?.trim() || "",
      mobile: data.mobile?.trim() || "",
      whatsappNumber: data.whatsappNumber?.trim() || "",
      address: data.address?.trim() || "",
      place: data.place?.trim() || "",
      sellerBillName: data.sellerBillName?.trim() || "",
      gemLocationText: data.gemLocationText?.trim() || "",
      state: data.state?.trim() || "",
      statementDescriptionName: descNames
    };

    // 3. Update if _id exists, else Create
    if (data._id && mongoose.Types.ObjectId.isValid(data._id)) {
      const updatedSeller = await Seller.findByIdAndUpdate(
        data._id,
        { $set: sellerData },
        { new: true, runValidators: true }
      );
      
      if (!updatedSeller) {
        return NextResponse.json({ error: "Seller not found" }, { status: 404 });
      }
      
      return NextResponse.json(updatedSeller, { status: 200 });
    }

    // Create new record
    const newSeller = await Seller.create(sellerData);
    return NextResponse.json(newSeller, { status: 201 });

  } catch (error: any) {
    console.error("Database Error Details:", error.message);
    return NextResponse.json(
      { error: error.message || "Failed to save seller information" }, 
      { status: 500 }
    );
  }
}

/**
 * PUT: Explicit Update method
 * (Optional: You can use this if you prefer calling method: "PUT" in frontend)
 */
export async function PUT(req: Request) {
  try {
    await connectDB();
    const data = await req.json();
    const { _id, ...updateData } = data;

    const updated = await Seller.findByIdAndUpdate(_id, updateData, { new: true });
    return NextResponse.json(updated, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }
}