import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { findVideos } from "@/lib/youtube.functions";

/**
 * A real YouTube video that plays in place. Shows the thumbnail first and only
 * loads the player when tapped. `pick` chooses which search result to show, so
 * two tiles with the same search don't repeat a video.
 */
export function VideoTile({
  query,
  title,
  pick = 0,
  shorts = false,
  className = "",
}: {
  query: string;
  title?: string;
  pick?: number;
  /** Vertical YouTube Shorts instead of regular videos. */
  shorts?: boolean;
  className?: string;
}) {
  const find = useServerFn(findVideos);
  const count = Math.min(3, pick + 1);
  const { data, isLoading } = useQuery({
    queryKey: ["youtube", query, count, shorts],
    queryFn: () => find({ data: { query, count, shorts } }),
    staleTime: Infinity,
    retry: 1,
  });
  const [playing, setPlaying] = useState(false);
  const video = data?.videos[pick] ?? data?.videos[0];
  const label = title || video?.title || query;

  const shell = `relative rounded-2xl overflow-hidden bg-neutral-900 border border-border ${className}`;

  if (isLoading) {
    return (
      <div className={`${shell} animate-pulse flex items-center justify-center`}>
        <span className="text-[11px] uppercase tracking-widest text-white/40">Finding a video…</span>
      </div>
    );
  }

  if (!video) {
    return (
      <a
        href={`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`}
        target="_blank"
        rel="noreferrer"
        className={`${shell} flex flex-col items-center justify-center gap-2 p-4 text-center text-white/80 hover:text-white`}
      >
        <span className="text-2xl" aria-hidden>▶</span>
        <span className="text-sm">{label}</span>
        <span className="text-[11px] text-white/50">Open on YouTube</span>
      </a>
    );
  }

  if (playing) {
    return (
      <div className={shell}>
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0&playsinline=1&modestbranding=1`}
          title={video.title || label}
          className="absolute inset-0 w-full h-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); setPlaying(true); }}
      aria-label={`Play video: ${video.title || label}`}
      className={`${shell} group/video cursor-pointer text-left block w-full`}
    >
      <img
        src={`https://i.ytimg.com/vi/${video.id}/${shorts ? "oar2" : "hqdefault"}.jpg`}
        onError={(e) => {
          const el = e.currentTarget;
          if (el.dataset["fb"] !== "1") {
            el.dataset["fb"] = "1";
            el.src = `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
          }
        }}
        alt=""
        loading="lazy"
        draggable={false}
        className="absolute inset-0 w-full h-full object-cover [filter:saturate(0.8)_brightness(0.8)] group-hover/video:[filter:none] transition-all duration-500"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/30" />
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="w-14 h-14 rounded-full bg-white/90 text-black flex items-center justify-center text-xl pl-1 shadow-lg group-hover/video:scale-110 transition-transform" aria-hidden>
          ▶
        </span>
      </div>
      <div className="absolute bottom-0 left-0 right-0 p-3">
        <div className="text-sm text-white leading-tight line-clamp-2">{video.title || label}</div>
        {video.channel && <div className="text-[11px] text-white/60 mt-0.5 truncate">{video.channel}</div>}
      </div>
    </button>
  );
}
