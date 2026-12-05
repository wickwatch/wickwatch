import { GlobalPause, IsoTime } from "@wickwatch/core";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { actor, requireAdmin, requireConfirmationWord } from "../plugins/auth";
import { ErrorBody } from "../plugins/errors";
import type { GlobalPauseService } from "../services/global-pause";

/** The longest a pause may be set to end by itself; longer ones are left open and resumed by hand. */
const MAX_UNTIL_MS = 90 * 24 * 60 * 60 * 1000;

export const pauseRoutes: FastifyPluginAsyncTypebox<{ pause: GlobalPauseService }> = async (app, { pause }) => {
  app.get(
    "/pause",
    {
      schema: {
        tags: ["system"],
        summary: "The global pause, if wickwatch is paused",
        response: { 200: Type.Object({ pause: Type.Optional(GlobalPause) }) },
      },
    },
    async () => {
      const current = pause.current();
      return current ? { pause: current } : {};
    },
  );

  app.post(
    "/pause",
    {
      preHandler: [requireAdmin, requireConfirmationWord("pause")],
      schema: {
        tags: ["system"],
        summary: "Pause wickwatch: stop all bots and stop asking the broker",
        description:
          "Destructive: stops every instance that runs; positions stay open. `confirm` must be " +
          '"pause". The emergency stop still works; positions are not listed meanwhile. With `until` it ends by itself.',
        body: Type.Object({ confirm: Type.String(), until: Type.Optional(IsoTime) }),
        response: {
          200: Type.Object({
            pause: GlobalPause,
            stopped: Type.Array(Type.String()),
            failed: Type.Array(Type.String(), { description: "Instances it could not stop: they keep running." }),
          }),
          400: ErrorBody,
          403: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { until } = request.body;
      if (until !== undefined) {
        const ms = Date.parse(until) - Date.now();
        if (!(ms > 0 && ms <= MAX_UNTIL_MS)) return reply.code(400).send({ error: "invalid_input" });
      }
      const by = request.apiToken?.name ?? request.user?.username;
      const result = await pause.pause({ until, by }, actor(request));
      return result
        ? { pause: result.pause, stopped: result.stopped, failed: result.failed }
        : reply.code(409).send({ error: "already_paused" });
    },
  );

  app.delete(
    "/pause",
    {
      preHandler: requireAdmin,
      schema: {
        tags: ["system"],
        summary: "Resume wickwatch: start the bots the pause stopped",
        response: {
          200: Type.Object({
            failed: Type.Array(Type.String(), {
              description: "Bots without a managed row it could not start: they stay stopped.",
            }),
            leftStopped: Type.Array(Type.String(), {
              description:
                "Bots without a managed row the pause stopped while running unhealthy or in an unknown state: not started again.",
            }),
            notStopped: Type.Array(Type.String(), {
              description:
                "Bots of an account emergency-stopped during the resume that it started but could not stop again: they run.",
            }),
          }),
          403: ErrorBody,
        },
      },
    },
    async (request) => {
      const result = await pause.resume(actor(request));
      return {
        failed: result?.failed ?? [],
        leftStopped: result?.leftStopped ?? [],
        notStopped: result?.notStopped ?? [],
      };
    },
  );
};
