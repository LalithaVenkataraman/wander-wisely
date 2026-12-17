import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { searchYoutube } from "./youtube.server";

const Input = z.object({
  query: z.string().trim().min(2).max(120),
  count: z.number().int().min(1).max(3).default(1),
  shorts: z.boolean().default(false),
});

export const findVideos = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => Input.parse(d))
  .handler(async ({ data }) => ({ videos: await searchYoutube(data.query, data.count, data.shorts) }));
