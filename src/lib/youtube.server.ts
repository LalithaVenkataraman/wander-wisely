// Finds real, embeddable YouTube videos for a search phrase without an API key
// or any sign-in: reads the public results page, then confirms each candidate
// can be embedded through YouTube's public oEmbed endpoint.

export type FoundVideo = { id: string; title: string; channel: string };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

async function checkEmbeddable(id: string): Promise<FoundVideo | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
      { headers: { "User-Agent": UA } },
    );
    if (!res.ok) return null; // 401 = embedding disabled, 403/404 = private or gone
    const j = (await res.json()) as { title?: string; author_name?: string };
    return { id, title: j.title ?? "", channel: j.author_name ?? "" };
  } catch {
    return null;
  }
}

export async function searchYoutube(query: string, count: number, shorts = false): Promise<FoundVideo[]> {
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(shorts ? `${query} shorts` : query)}&hl=en`,
      {
        headers: {
          "User-Agent": UA,
          "Accept-Language": "en-US,en;q=0.9",
          Cookie: "CONSENT=YES+1; SOCS=CAI",
        },
      },
    );
    if (!res.ok) return [];
    const html = await res.text();
    const ids: string[] = [];
    // Shorts and regular videos sit in different parts of the results page.
    const re = shorts
      ? /"reelWatchEndpoint":\{"videoId":"([A-Za-z0-9_-]{11})"/g
      : /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && ids.length < count + 3) {
      const id = m[1];
      if (id && !ids.includes(id)) ids.push(id);
    }
    const checked = await Promise.all(ids.map(checkEmbeddable));
    return checked.filter((v): v is FoundVideo => v !== null).slice(0, count);
  } catch (err) {
    console.error("youtube search failed", err);
    return [];
  }
}
