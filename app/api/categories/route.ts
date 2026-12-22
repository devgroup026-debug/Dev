import { NextResponse } from "next/server";
import clientPromise from "@/lib/mongodb";
import Category from "@/models/Category";
import mongoose from "mongoose";
import { MONGOOSE_OPTS } from "@/lib/mongoOptions";

export async function GET() {
  await clientPromise;
  if (mongoose.connection.readyState !== 1) await mongoose.connect(process.env.MONGODB_URI!, MONGOOSE_OPTS);
  const categories = await Category.find({});
  return NextResponse.json(categories);
}

export async function POST(req: Request) {
  const { name } = await req.json();
  await clientPromise;
  if (mongoose.connection.readyState !== 1) await mongoose.connect(process.env.MONGODB_URI!, MONGOOSE_OPTS);
  const newCat = await Category.create({ name });
  return NextResponse.json(newCat);
}