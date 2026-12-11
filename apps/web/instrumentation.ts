import type { Instrumentation } from "next";

/** A szerveroldali (renderelési, route handler) hibák a saját hibagyűjtésbe: a rendszer-hub „Hibák” oldala. */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordError } = await import("@mvk/db/errors");
  const e = err instanceof Error ? err : new Error(String(err));
  recordError({
    source: "web",
    level: "error",
    kind: `${request.method} ${context.routePath}`,
    message: e.message,
    stack: e.stack ?? null,
    context: { path: request.path.split("?")[0], routeType: context.routeType },
  });
};
