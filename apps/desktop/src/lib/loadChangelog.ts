import { parseReleaseNotes, groupReleaseSections } from "./changelogParser";

export async function loadChangelog(tag: string) {
  const response = await fetch(
    `https://api.github.com/repos/ilanzgx/multistream/releases/tags/${tag}`,
    { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10000) }
  );
  if (!response.ok) throw new Error(`GitHub release request failed (${response.status})`);

  const data: { tag_name: string; published_at?: string; body?: string } = await response.json();
  if (data.tag_name !== tag) throw new Error("Unexpected release tag");

  const parsed = parseReleaseNotes(data.body ?? "");
  return {
    publishedAt: data.published_at,
    isMaintenance: parsed.isMaintenance,
    ...groupReleaseSections(parsed.sections),
  };
}
