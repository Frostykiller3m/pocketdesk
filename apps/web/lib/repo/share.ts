/** Share target sends ?repo=<url>&text=<text>; some apps put the link inside the text. */
export function sharedRepoUrl(p: { repo?: string; text?: string }): string {
  const fromText = p.text?.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+/)?.[0];
  return (p.repo?.startsWith("https://") ? p.repo : fromText) ?? p.repo ?? "";
}
