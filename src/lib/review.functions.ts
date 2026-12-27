import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { runReview } from "@/lib/review.server";

/** Read-only second opinion on a job; never writes business data. */
export const reviewJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    stage: z.enum(["grobkosten", "offerte", "regie"]),
    known: z.array(z.string().max(400)).max(20).default([]),
    force: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }) => runReview(context.supabase as never, data.jobId, data.stage, data.known, { userId: context.userId, force: data.force === true }));
