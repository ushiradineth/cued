import { matchesClip, type clipSummary } from "../domain/clips";

export type ClipSummary = ReturnType<typeof clipSummary>;

const stages = [
  ["all", "All"],
  ["uploaded", "Uploaded"],
  ["treated", "Treated"],
  ["rendered", "Rendered"],
  ["approved", "Approved"],
  ["scheduled", "Scheduled"],
  ["done", "Done"],
  ["problems", "Problems"],
] as const;

export function queueState(params: URLSearchParams) {
  return {
    filter: (params.get("filter") ?? "").trim().slice(0, 120),
    stage: stages.find(([key]) => key === params.get("stage"))?.[0] ?? "all",
    sort: params.get("sort") === "desc" ? ("desc" as const) : ("asc" as const),
  };
}
export type QueueState = ReturnType<typeof queueState>;

export function queueUrl({ filter, stage, sort }: QueueState) {
  const query = new URLSearchParams();
  if (filter) query.set("filter", filter);
  if (stage !== "all") query.set("stage", stage);
  if (sort === "desc") query.set("sort", sort);
  return query.size ? `/?${query}` : "/";
}

function stageOf(clip: ClipSummary): Exclude<QueueState["stage"], "all"> {
  if (
    clip.status === "rejected" ||
    clip.renderStatus === "failed" ||
    clip.posts.some(
      (post) => post.status === "failed" || post.status === "needs_check",
    )
  )
    return "problems";
  if (clip.status === "scheduled" || clip.status === "done") return clip.status;
  if (clip.approved) return "approved";
  if (clip.hasExport) return "rendered";
  return clip.version > 1 ? "treated" : "uploaded";
}

export function canQueueRender(clip: ClipSummary) {
  return (
    clip.hasOriginal &&
    clip.status !== "rejected" &&
    (clip.renderStatus === "new" || clip.renderStatus === "failed")
  );
}

export function canRenderTreated(clip: ClipSummary) {
  return clip.version > 1 && canQueueRender(clip);
}

export function nextPostAt(clip: ClipSummary) {
  let next: number | undefined;
  for (const post of clip.posts) {
    if (
      post.status === "queued" &&
      post.scheduledAt !== null &&
      (next === undefined || post.scheduledAt < next)
    )
      next = post.scheduledAt;
  }
  return next;
}

export function queueModel(all: ClipSummary[], state: QueueState) {
  const groups = all
    .filter((clip) => matchesClip(clip, state.filter))
    .map((clip) => ({ clip, stage: stageOf(clip) }));
  const counts = stages.map(([stage, label]) => ({
    stage,
    label,
    count:
      stage === "all"
        ? groups.length
        : groups.filter((group) => group.stage === stage).length,
  }));
  const clips = groups
    .filter(({ stage }) => state.stage === "all" || state.stage === stage)
    .map(({ clip }) => clip)
    .sort((a, b) =>
      state.sort === "asc"
        ? a.id.localeCompare(b.id)
        : b.id.localeCompare(a.id),
    );
  return {
    state,
    clips,
    counts,
    canRenderAll: all.some(canRenderTreated),
    rendering: all.filter((clip) => clip.renderStatus === "rendering").length,
    publishing: all.reduce(
      (count, clip) =>
        count +
        clip.posts.filter(
          (post) => post.status === "processing" || post.status === "uploading",
        ).length,
      0,
    ),
  };
}
