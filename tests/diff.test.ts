import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../src/diff.js';

const MULTI_FILE = `diff --git a/src/http.ts b/src/http.ts
index 1a2b3c4..5d6e7f8 100644
--- a/src/http.ts
+++ b/src/http.ts
@@ -10,3 +10,6 @@ export async function get(url: string) {
-  return fetch(url);
+  return retry(() => fetch(url), 3);
+  // retries on 5xx
 }
diff --git a/README.md b/README.md
index aaaaaaa..bbbbbbb 100644
--- a/README.md
+++ b/README.md
@@ -1,2 +1,2 @@
-# widget
+# widget (retrying)
`;

describe('parseUnifiedDiff', () => {
  it('parses per-file additions and deletions', () => {
    const diff = parseUnifiedDiff(MULTI_FILE);
    expect(diff.files).toHaveLength(2);
    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(2);
    expect(diff.changedLines).toBe(5);
    expect(diff.isEmpty).toBe(false);

    const source = diff.files[0];
    expect(source?.path).toBe('src/http.ts');
    expect(source?.status).toBe('modified');
    expect(source?.additions).toBe(2);
    expect(source?.deletions).toBe(1);
    expect(source?.addedLines).toEqual(['  return retry(() => fetch(url), 3);', '  // retries on 5xx']);
  });

  it('detects added and deleted files', () => {
    const patch = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
diff --git a/old.txt b/old.txt
deleted file mode 100644
index 1111111..0000000
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
`;
    const diff = parseUnifiedDiff(patch);
    expect(diff.files.map((file) => [file.path, file.status])).toEqual([
      ['src/new.ts', 'added'],
      ['old.txt', 'deleted'],
    ]);
    expect(diff.files[0]?.additions).toBe(2);
    expect(diff.files[1]?.deletions).toBe(1);
  });

  it('tracks renames with the previous path', () => {
    const patch = `diff --git a/src/a.ts b/src/b.ts
similarity index 100%
rename from src/a.ts
rename to src/b.ts
`;
    const [file] = parseUnifiedDiff(patch).files;
    expect(file?.path).toBe('src/b.ts');
    expect(file?.previousPath).toBe('src/a.ts');
    expect(file?.status).toBe('renamed');
  });

  it('marks binary files and never counts their lines', () => {
    const patch = `diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..2222222
Binary files /dev/null and b/logo.png differ
`;
    const [file] = parseUnifiedDiff(patch).files;
    expect(file?.binary).toBe(true);
    expect(file?.additions).toBe(0);
    expect(file?.path).toBe('logo.png');
  });

  it('parses plain `diff -u` output without git headers', () => {
    const patch = `--- a/notes.txt\t2024-01-01
+++ b/notes.txt\t2024-01-02
@@ -1 +1,2 @@
 hello
+world
`;
    const diff = parseUnifiedDiff(patch);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]?.path).toBe('notes.txt');
    expect(diff.additions).toBe(1);
  });

  it('handles CRLF input and "no newline" markers', () => {
    const patch = 'diff --git a/x.ts b/x.ts\r\n--- a/x.ts\r\n+++ b/x.ts\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n\\ No newline at end of file\r\n';
    const diff = parseUnifiedDiff(patch);
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.files[0]?.addedLines).toEqual(['b']);
  });

  it('does not treat content starting with --- as a file header', () => {
    const patch = `diff --git a/x.md b/x.md
--- a/x.md
+++ b/x.md
@@ -1,2 +1,2 @@
 title
--- old rule
++++ new rule
`;
    const diff = parseUnifiedDiff(patch);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]?.path).toBe('x.md');
    expect(diff.files[0]?.deletions).toBe(1);
  });

  it('returns an empty diff for empty input', () => {
    const diff = parseUnifiedDiff('');
    expect(diff.isEmpty).toBe(true);
    expect(diff.changedLines).toBe(0);
  });
});
