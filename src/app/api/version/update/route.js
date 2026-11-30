import { NextResponse } from "next/server";

// YurRouter: self-update via npm is DISABLED on purpose.
// The upstream flow ran `npm i -g 9router@latest`, which would replace this
// fork with upstream 9Router. YurRouter is not published on npm; updates
// come from the YurRouter git repo (github.com/zakirudwan/yurrouter):
// git pull + npm run build. Refuse here so the updater can never be
// triggered through the API, even by an old client.
export async function POST() {
  return NextResponse.json(
    {
      success: false,
      message:
        "Self-update is disabled in YurRouter. Update from the YurRouter git repo instead: git pull && npm run build (github.com/zakirudwan/yurrouter).",
    },
    { status: 403 }
  );
}
