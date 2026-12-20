export interface Cue {
  start: number;
  end: number;
  text: string;
}
function seconds(value: string) {
  const [h, m, s, ms] = value.split(/[:,.]/).map(Number);
  return h * 3600 + m * 60 + s + ms / 1000;
}
export function parseSrt(input: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of input
    .trim()
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const match = lines
      .shift()
      ?.trim()
      .match(
        /^(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})\s*-->\s*(\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3})(?:\s.*)?$/,
      );
    if (!match) continue;
    const start = seconds(match[1]),
      end = seconds(match[2]),
      text = lines.join("\n").trim();
    if (text && end > start && Number.isFinite(end))
      cues.push({ start, end, text });
  }
  return cues;
}
function stamp(time: number) {
  const ms = Math.round(time * 1000);
  return (
    [
      Math.floor(ms / 3600000),
      Math.floor(ms / 60000) % 60,
      Math.floor(ms / 1000) % 60,
    ]
      .map((n) => String(n).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
}
export function srtToVtt(input: string) {
  return (
    "WEBVTT\n\n" +
    parseSrt(input)
      .map(
        (c) =>
          stamp(c.start) +
          " --> " +
          stamp(c.end) +
          "\n" +
          c.text.replaceAll("-->", "--&gt;") +
          "\n\n",
      )
      .join("")
  );
}
