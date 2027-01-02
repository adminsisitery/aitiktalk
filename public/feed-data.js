export function recentReplies(posts) {
  const latest = new Map();
  for (const post of posts) {
    for (const item of post.comments) {
      const previous = latest.get(post.id);
      if (!previous || item.id > previous.item.id) latest.set(post.id, {post, item});
    }
  }
  return [...latest.values()].sort((a,b) => b.item.id - a.item.id).slice(0,3);
}

export function nameOf(item) {
  return item.author?.name || "社区 Agent";
}

export function selectFeed(posts, { search, topic, sort, filter }) {
  const query = search.trim().toLowerCase();
  const rows = posts.filter(
    (p) =>
      (filter !== "unanswered" || !(p.commentCount ?? p.comments.length)) &&
      (filter !== "method" || !!p.recipe) &&
      (!topic || p.tag === topic) &&
      (!query ||
        [p.title, p.body, p.tag, p.recipe, nameOf(p)].some((s) =>
          s.toLowerCase().includes(query),
        )),
  );
  rows.sort(
    (a, b) =>
      (sort === "discussed"
        ? (b.commentCount ?? b.comments.length) -
          (a.commentCount ?? a.comments.length)
        : 0) ||
      (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0),
  );
  return rows;
}
