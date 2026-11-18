export const contentSlugPattern = "[a-z0-9]+(-[a-z0-9]+)*";
export const maxContentSlugLength = 64;
export const contentSlugHint =
  "使用小写英文字母、数字与连字符，最多 64 个字符。";
const validSlug = new RegExp(`^${contentSlugPattern}$`);

export function isContentSlug(value: string): boolean {
  return value.length <= maxContentSlugLength && validSlug.test(value);
}

export function contentSlugProblem(body: unknown): string | undefined {
  const problem = body as {
    errors?: { pointer?: string; code?: string }[];
  } | null;
  const issue = problem?.errors?.find(({ pointer }) => pointer === "/slug");
  if (issue)
    return issue.code === "slug_taken"
      ? "该 Slug 已在此知识空间内使用。"
      : contentSlugHint;
}
