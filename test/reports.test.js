import test from "node:test";
import assert from "node:assert/strict";
import { buildReportEmbed } from "../server/discord-log.js";
import { buildEventPhaseAnnouncement } from "../server/event-announce.js";

const report = {
  id: "REP-A1B2C3",
  title: "Тренировка GOLD SQND · CQB",
  kind: "TRAINING",
  kindLabel: "ТРЕНИРОВКА",
  unit: "GOLD SQND",
  date: "2026-11-21",
  body: "Отработали CQB и дисциплину.",
  attendees: ["Shvartz", "ZarMetik"],
  photos: ["https://example.com/one.png", "https://example.com/two.png"],
  author: "Shvartz",
  at: "2026-11-21T18:00:00.000Z"
};

test("report embed carries the template fields and photos", () => {
  const payload = buildReportEmbed(report);
  const embed = payload.embeds[0];
  const byName = Object.fromEntries(embed.fields.map((field) => [field.name, field.value]));

  assert.match(embed.title, /РАПОРТ/);
  assert.match(embed.title, /ТРЕНИРОВКА/);
  assert.equal(byName["ПОДРАЗДЕЛЕНИЕ"], "GOLD SQND");
  assert.equal(byName["ДАТА"], "21.11.2026");
  assert.match(byName["БЫЛИ НА ИВЕНТЕ · 2"], /1\. Shvartz/);
  assert.match(byName["ФОТОГРАФИИ"], /example\.com\/one\.png/);
  assert.equal(embed.image.url, "https://example.com/one.png");
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
});

test("report embed without photos has no image block", () => {
  const payload = buildReportEmbed({ ...report, photos: [] });
  assert.equal(payload.embeds[0].image, undefined);
});

test("event start and finish announcements differ in title and colour", () => {
  const event = {
    id: "EVT-1",
    name: "ОПЕРАЦИЯ «ТЁМНАЯ ВОДА»",
    type: "OPERATION",
    date: "2026-11-25",
    time: "19:00",
    points: 25
  };

  const start = buildEventPhaseAnnouncement(event, "shvartz", null, "start");
  const finish = buildEventPhaseAnnouncement(event, "shvartz", null, "finish");

  assert.match(start.content, /СТАРТ ИВЕНТА/);
  assert.match(finish.content, /ЗАВЕРШЁН/);
  assert.notEqual(start.embeds[0].color, finish.embeds[0].color);
  assert.equal(start.embeds[0].fields[0].value, "25.11.2026");
});
