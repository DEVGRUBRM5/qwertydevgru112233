import test from "node:test";
import assert from "node:assert/strict";
import { decodeDataUrlFiles, MAX_FILES } from "../server/uploads.js";

// 1×1 пиксель PNG.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("decodes a valid image data URL into a buffer", () => {
  const { files, skipped } = decodeDataUrlFiles([{ name: "Training photo.png", dataUrl: PNG }]);

  assert.equal(skipped, 0);
  assert.equal(files.length, 1);
  assert.equal(files[0].contentType, "image/png");
  assert.match(files[0].name, /^Training-photo\.png$/);
  assert.ok(files[0].data.length > 0);
});

test("skips unsupported or malformed entries", () => {
  const { files, skipped } = decodeDataUrlFiles([
    "data:text/plain;base64,SGVsbG8=",
    "not-a-data-url",
    { name: "ok.jpg", dataUrl: PNG }
  ]);

  assert.equal(files.length, 1);
  assert.equal(skipped, 2);
  assert.match(files[0].name, /\.png$/);
});

test("ignores empty input and caps the number of files", () => {
  assert.deepEqual(decodeDataUrlFiles(undefined), { files: [], skipped: 0 });
  assert.deepEqual(decodeDataUrlFiles([]), { files: [], skipped: 0 });

  const many = Array.from({ length: MAX_FILES + 3 }, (_, index) => ({
    name: `photo-${index}.png`,
    dataUrl: PNG
  }));
  assert.equal(decodeDataUrlFiles(many).files.length, MAX_FILES);
});

test("falls back to a generated name when the file name is empty", () => {
  const { files } = decodeDataUrlFiles([{ dataUrl: PNG }]);
  assert.equal(files[0].name, "photo-1.png");
});
