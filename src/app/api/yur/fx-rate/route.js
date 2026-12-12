import { NextResponse } from "next/server";
import { getFxRate, setFxOverride } from "@/lib/yur/fxRate.js";
export const dynamic="force-dynamic";
export async function GET(){return NextResponse.json(await getFxRate());}
export async function PUT(request){try{const b=await request.json();await setFxOverride(b.rate??null);return NextResponse.json(await getFxRate());}catch(e){return NextResponse.json({error:e.message},{status:400});}}
