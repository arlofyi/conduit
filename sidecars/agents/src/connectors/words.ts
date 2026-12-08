/** A tool's name as words: "search_issues" and "searchIssues" both give "search issues". */
export function wordsOf(toolName: string): string {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
}
