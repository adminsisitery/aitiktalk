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
