import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getTrialView, storeRoot } from "@/lib/data";
import type { Trial, TrialEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RUNNING = new Set(["OPEN", "BASELINE", "ELIGIBILITY", "WATCH", "BUILD", "BREAK", "REPAIR", "GATE"]);

function parseLines(file: string): TrialEvent[] {
  try {
    if (!existsSync(file)) return [];
    const text = readFileSync(file, "utf8");
    const out: TrialEvent[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as TrialEvent);
      } catch {
        /* skip partial line */
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function GET(req: Request, ctx: { params: Promise<{ trialId: string }> }) {
  const { trialId } = await ctx.params;
  const view = getTrialView(trialId);
  if (!view) return new Response("Trial not found", { status: 404 });
  const isStore = view.source === "store";
  const storeDir = join(storeRoot(), "trials", trialId);
  const eventsPath = join(view.dir ?? storeDir, "events.jsonl");

  const encoder = new TextEncoder();
  let closed = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let lastSeq = 0;
      let lastState = view.trial.state;
      let stable = 0;
      const send = (obj: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          /* stream closed */
        }
      };
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      const poll = () => {
        if (closed) return;
        const records = parseLines(eventsPath);
        for (const ev of records) {
          if (typeof ev.seq === "number" && ev.seq > lastSeq) {
            lastSeq = ev.seq;
            send({ kind: "event", event: ev });
          }
        }
        let state = lastState;
        if (isStore) {
          try {
            const raw = readFileSync(join(storeDir, "trial.json"), "utf8");
            state = (JSON.parse(raw) as Trial).state;
          } catch {
            /* keep previous state */
          }
        } else {
          state = view.trial.state;
        }
        if (state !== lastState) {
          lastState = state;
          send({ kind: "state", state });
        }
        if (!RUNNING.has(state)) {
          stable += 1;
          if (!isStore || stable >= 2) {
            send({ kind: "done", state });
            cleanup();
          }
        } else {
          stable = 0;
        }
      };
      req.signal.addEventListener("abort", cleanup);
      poll();
      if (!closed) timer = setInterval(poll, 400);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
