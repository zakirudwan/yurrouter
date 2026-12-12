import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { clearDashboardAuthCookie, revokeAllDashboardSessions, verifyDashboardPassword } from "@/lib/auth/dashboardSession";
export async function POST(request){const b=await request.json().catch(()=>({}));if(!(await verifyDashboardPassword(b.password)))return NextResponse.json({error:"Password salah"},{status:401});await revokeAllDashboardSessions();const c=await cookies();clearDashboardAuthCookie(c);return NextResponse.json({success:true});}
