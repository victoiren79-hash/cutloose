/**
 * Custom node:test reporter used by Cutloose Watch/Baseline.
 * Emits one prefixed JSON line per leaf test so results can be parsed reliably.
 * Usage: node --test --test-reporter=<abs path to this file>
 */
export default async function* cutlooseReporter(source) {
  for await (const event of source) {
    const type = event?.type;
    if (type !== "test:pass" && type !== "test:fail" && type !== "test:skip" && type !== "test:todo") continue;
    const data = event.data ?? {};
    if (data.details && data.details.type === "suite") continue;
    const status = type === "test:pass" ? "passed" : type === "test:fail" ? "failed" : type === "test:todo" ? "todo" : "skipped";
    const record = {
      event: status,
      name: String(data.name ?? "(unnamed)"),
      file: data.file ? String(data.file) : undefined,
      nesting: data.nesting ?? 0,
    };
    yield "@@CLTEST@@" + JSON.stringify(record) + "\n";
  }
}
