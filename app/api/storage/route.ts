import { NextRequest } from "next/server";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";

type StorageMap = Record<string, string>;

const dataDir = path.join(process.cwd(), ".data");
const dataFile = path.join(dataDir, "assistant-storage.json");

async function readStore(): Promise<StorageMap> {
  try {
    const raw = await readFile(dataFile, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function writeStore(store: StorageMap) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(dataFile, JSON.stringify(store, null, 2), "utf8");
}

function getKey(req: NextRequest) {
  const key = req.nextUrl.searchParams.get("key") ?? "";
  if (!key || key.length > 500) throw new Error("Invalid storage key");
  return key;
}

export async function GET(req: NextRequest) {
  try {
    const key = getKey(req);
    const store = await readStore();
    return Response.json({ value: store[key] ?? null });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const key = getKey(req);
    const { value } = (await req.json()) as { value?: string };
    if (typeof value !== "string") throw new Error("Invalid storage value");
    const store = await readStore();
    store[key] = value;
    await writeStore(store);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const key = getKey(req);
    const store = await readStore();
    delete store[key];
    await writeStore(store);
    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
