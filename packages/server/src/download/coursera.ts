import { load } from "cheerio";
import type { CourseManifest } from "@slatedock/shared";
import {
  Control,
  DownloadError,
  DownloadHttpError,
  type Remote,
} from "./transfer.js";

export type Options = {
  slug: string;
  resolution: number;
  subtitleLangs: string[];
  segments: number;
  concurrency: number;
  destinationSourceId: string;
};
export type Task = {
  path: string;
  data?: string;
  remote?: Remote;
  unavailable?: () => void;
};
type RecordData = Record<string, any>;
const origin = "https://www.coursera.org";
const encode = encodeURIComponent;
const courseFields = [
  "brandingImage",
  "certificatePurchaseEnabledAt",
  "partners.v1(squareLogo,rectangularLogo)",
  "instructors.v1(fullName)",
  "overridePartnerLogos",
  "sessionsEnabledAt",
  "domainTypes",
  "premiumExperienceVariant",
  "isRestrictedMembership",
].join(",");
const materialFields = [
  "moduleIds",
  "onDemandCourseMaterialModules.v1(name,slug,description,timeCommitment,lessonIds,optional,learningObjectives)",
  "onDemandCourseMaterialLessons.v1(name,slug,timeCommitment,elementIds,optional,trackId)",
  "onDemandCourseMaterialPassableItemGroups.v1(requiredPassedCount,passableItemGroupChoiceIds,trackId)",
  "onDemandCourseMaterialPassableItemGroupChoices.v1(name,description,itemIds)",
  "onDemandCourseMaterialPassableLessonElements.v1(gradingWeight,isRequiredForPassing)",
  "onDemandCourseMaterialItems.v2(name,slug,timeCommitment,contentSummary,isLocked,lockableByItem,itemLockedReasonCode,trackId,lockedStatus,itemLockSummary)",
  "onDemandCourseMaterialTracks.v1(passablesCount)",
].join(",");
export function slugFrom(value: string) {
  const url = new URL(value);
  const slug = /^\/learn\/([a-z0-9][a-z0-9-]{0,149})(?:\/|$)/.exec(
    url.pathname,
  )?.[1];
  if (
    !slug ||
    !["https://coursera.org", origin].includes(url.origin) ||
    url.username ||
    url.password
  )
    throw Error();
  return slug;
}
export function auth(body: RecordData) {
  const value = body.cauth?.trim();
  if (body.cookiesTxt) {
    if (value) throw Error();
    const pairs: string[] = [];
    for (const line of body.cookiesTxt.replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const fields = line.replace(/^#HttpOnly_/i, "").split("\t");
      if (
        fields.length !== 7 ||
        !/^\.?(?:[a-z0-9-]+\.)*coursera\.org$/i.test(fields[0])
      )
        continue;
      const [, , , , , name, content] = fields;
      if (
        !/^[!#$%&'*+.^_`|~a-z0-9-]+$/i.test(name) ||
        /[^\x20-\x7e]|;/.test(content)
      )
        throw Error();
      pairs.push(name + "=" + content);
    }
    if (!pairs.some((pair) => /^CAUTH=.+/.test(pair))) throw Error();
    return pairs.join("; ");
  }
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 8192 ||
    !/^[\x21-\x7e]+$/.test(value) ||
    /[;,"\\]/.test(value)
  )
    throw Error();
  return "CAUTH=" + value;
}
function renderCml(xml: string) {
  const $ = load(xml, { xml: true });
  $("script,style,iframe,object,embed").remove();
  $("*").each((_, node) => {
    if (!("attribs" in node)) return;
    const el = $(node),
      name = node.name;
    const attrs = el.attr() ?? {};
    if (name === "text" && attrs.variant === "heading") node.name = "h2";
    else
      node.name =
        (
          {
            text: "p",
            list: "ul",
            item: "li",
            link: "a",
            codeblock: "pre",
            heading: "h2",
          } as Record<string, string>
        )[name] ??
        (/^(p|span|div|pre|code|strong|b|i|em|a|br|ul|ol|li|h[1-6]|table|tr|td|th|blockquote|sup|sub)$/.test(
          name,
        )
          ? name
          : "div");
    const href = attrs.href ?? attrs.url;
    node.attribs = {};
    if (node.name === "a" && /^https?:\/\//i.test(href)) el.attr("href", href);
    if (name === "math" || name === "equation") {
      node.name = "span";
      el.text("\\(" + (attrs.latex ?? attrs.value ?? el.text()) + "\\)");
    }
  });
  return (
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="../../../resource/katex/katex.min.css"><main>' +
    $.root().html() +
    '</main><script src="../../../resource/katex/katex.min.js"></script><script src="../../../resource/katex/contrib/auto-render.min.js"></script><script>renderMathInElement(document.body)</script>'
  );
}
const array = (v: any): RecordData[] => (Array.isArray(v) ? v : []);
const linked = (data: RecordData, name: string) => array(data.linked?.[name]);
const nameOf = (v: RecordData) => String(v.name || v.slug || v.id);
const safe = (v: string) =>
  v
    .replace(/[^a-z0-9._-]/gi, "_")
    .slice(-75)
    .replace(/[.]+$/, "") || "file";
function lookup(rows: RecordData[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return (ids: string[] = []) => ids.flatMap((id) => byId.get(id) ?? []);
}
function curriculum(data: RecordData) {
  const modules = linked(data, "onDemandCourseMaterialModules.v1");
  const lessons = linked(data, "onDemandCourseMaterialLessons.v1");
  const items = linked(data, "onDemandCourseMaterialItems.v2");
  const findItems = lookup(items);
  const findGroups = lookup(
    linked(data, "onDemandCourseMaterialPassableItemGroups.v1"),
  );
  const findChoices = lookup(
    linked(data, "onDemandCourseMaterialPassableItemGroupChoices.v1"),
  );
  const moduleIds = data.elements?.[0]?.moduleIds;
  return {
    counts: {
      modules: modules.length,
      lessons: lessons.length,
      items: items.length,
      locked: items.filter((item) => item.isLocked === true).length,
    },
    modules: moduleIds?.length ? lookup(modules)(moduleIds) : modules,
    lessons: lookup(lessons),
    items(lesson: RecordData) {
      if (lesson.itemIds?.length) return findItems(lesson.itemIds);
      const ids = new Set<string>();
      for (const element of lesson.elementIds ?? []) {
        const ref = element?.definition ?? element;
        const id = String(
          ref?.itemId ?? ref?.passableItemGroupId ?? ref?.id ?? ref,
        ).replace(/^[^~]+~/, "");
        const [group] = findGroups([id]);
        if (!group) ids.add(id);
        else
          for (const choice of findChoices(group.passableItemGroupChoiceIds))
            for (const itemId of choice.itemIds ?? []) ids.add(itemId);
      }
      return findItems([...ids]);
    },
  };
}
function videoSources(video: RecordData) {
  const variants: Record<string, { mp4VideoUrl?: string }> =
    video.sources?.byResolution ?? {};
  return Object.entries(variants)
    .flatMap(([key, source]) => {
      const height = Number.parseInt(key, 10);
      const url = source?.mp4VideoUrl;
      return Number.isFinite(height) && url ? [{ height, url }] : [];
    })
    .sort((a, b) => b.height - a.height);
}
function subtitleUrl(path: string) {
  return path.startsWith("/") ? origin + path : path;
}
function entry(v: RecordData, index: number) {
  return {
    id: String(v.id),
    index,
    slug: String(v.slug ?? v.id),
    name: nameOf(v),
    folder:
      String(index).padStart(2, "0") +
      "-" +
      safe(nameOf(v)).slice(0, 28).replace(/[.]+$/, ""),
  };
}
export class Coursera {
  constructor(
    private cookie: string,
    readonly control: Control,
    private request = fetch,
  ) {}
  clear() {
    this.cookie = "";
  }
  private api(
    path: string,
    params: Record<string, string> = {},
  ): Promise<RecordData> {
    // Match Coursera's field selectors and comma-separated asset IDs verbatim.
    const query = new URLSearchParams(params)
      .toString()
      .replaceAll("%28", "(")
      .replaceAll("%29", ")")
      .replace(/^ids=[^&]*/, (ids) => ids.replaceAll("%2C", ","));
    const url = origin + "/api/" + path + "?" + query;
    return this.control.retry(async (signal) => {
      const response = await this.request(url, {
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        headers: {
          ...(this.cookie ? { Cookie: this.cookie } : {}),
          Accept: "application/json",
        },
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new DownloadHttpError(url, response.status);
      }
      return response.json();
    });
  }
  private async optional(path: string, params: Record<string, string>) {
    try {
      return await this.api(path, params);
    } catch (e) {
      await this.control.ready();
      if (e instanceof DownloadHttpError && e.status === 404) return {};
      throw e;
    }
  }
  private async assets(key: string) {
    const data = await this.optional("onDemandLectureAssets.v1/" + key + "/", {
      includes: "openCourseAssets",
    });
    const assets = linked(data, "openCourseAssets.v1").filter(
      (a) => a.typeName === "asset" || a.typeName === "url",
    );
    const ids = assets
      .filter((a) => a.typeName === "asset")
      .map((a) => a.definition?.assetId)
      .filter(Boolean);
    const resolved = ids.length
      ? await this.optional("assets.v1", {
          ids: ids.join(","),
          fields:
            "audioSourceUrls, videoSourceUrls, videoThumbnailUrls, fileExtension, tags",
        })
      : {};
    return assets.map((a, index) => {
      const d = a.definition ?? {};
      const id = a.id ?? d.assetId ?? index;
      if (a.typeName === "url")
        return { id, name: String(d.name ?? "Attachment"), url: d.url };
      const asset = array(resolved.elements).find((x) => x.id === d.assetId);
      const name = String(asset?.name ?? d.name ?? "Attachment");
      const ext = String(asset?.fileExtension ?? "").replace(/^\./, "");
      return {
        id,
        name:
          ext && !name.toLowerCase().endsWith("." + ext.toLowerCase())
            ? name + "." + ext
            : name,
        url: asset?.url?.url,
      };
    });
  }
  async crawl(
    options: Options,
    report: (name: string, totalFiles: number) => void,
  ) {
    const { slug, resolution, subtitleLangs } = options;
    const metadata = await this.api("onDemandCourses.v1", {
      q: "slug",
      slug,
      includes: "instructorIds,partnerIds,_links",
      fields: courseFields,
    });
    const meta = metadata.elements?.[0];
    if (!meta?.id)
      throw new DownloadError(
        "Course not found. Check the course URL and enrollment.",
      );
    const id = String(meta.id);
    const cookieSent = Boolean(this.cookie);
    const data = await this.api("onDemandCourseMaterials.v2/", {
      q: "slug",
      slug,
      includes:
        "modules,lessons,passableItemGroups,passableItemGroupChoices,passableLessonElements,items,tracks,gradePolicy",
      fields: materialFields,
      showLockedItems: "true",
    });
    const refs = await this.optional("onDemandReferences.v1/", {
      courseId: id,
      q: "courseListed",
      fields: "name,shortId,slug,content",
      includes: "assets",
    });
    const canonicalSlug = String(meta.slug ?? slug);
    const url = origin + "/learn/" + encode(canonicalSlug);
    const stats = {
      modules: 0,
      lessons: 0,
      lectures: 0,
      supplements: 0,
      totalFiles: 0,
      totalBytes: 0,
      videos: 0,
      subtitles: 0,
      readings: 0,
      attachments: 0,
      unavailableAttachments: 0,
    };
    const manifest: CourseManifest = {
      course: {
        id,
        slug: canonicalSlug,
        name: String(meta.name ?? canonicalSlug),
        url,
        downloadedAt: "",
        references: array(refs.elements),
      },
      stats,
      modules: [],
      sharedFiles: {},
      notDownloadedItems: [],
    };
    const files: Task[] = [];
    const tree = curriculum(data);
    for (const m of tree.modules) {
      const mod: CourseManifest["modules"][number] = {
        ...entry(m, ++stats.modules),
        lessons: [],
      };
      manifest.modules.push(mod);
      for (const l of tree.lessons(m.lessonIds)) {
        const lesson: (typeof mod.lessons)[number] = {
          ...entry(l, mod.lessons.length + 1),
          items: [],
        };
        mod.lessons.push(lesson);
        stats.lessons++;
        let index = 0;
        for (const i of tree.items(l)) {
          await this.control.ready();
          const info = entry(i, ++index);
          const summary = i.contentSummary ?? {};
          const kind = String(summary.typeName ?? "unknown");
          const video = kind.toLowerCase() === "lecture",
            reading = kind.toLowerCase() === "supplement";
          const link =
            url +
            "/" +
            (video ? "lecture" : "supplement") +
            "/" +
            encode(info.id) +
            "/" +
            encode(info.slug);
          const skip = (reason: string) =>
            manifest.notDownloadedItems.push({
              name: info.name,
              courseraType: kind,
              reason,
              module: mod.name,
              lesson: lesson.name,
              url: video || reading ? link : url,
            });
          if (
            [m, l, i, i.itemLockSummary, summary, summary.definition].some(
              (x) =>
                x &&
                (x.isLocked === true ||
                  x.isLocked === "LOCKED_FULLY" ||
                  x.lockedStatus === "LOCKED_FULLY" ||
                  x.lockedStatus?.typeName === "LOCKED_FULLY" ||
                  x.itemLockedReasonCode === "LOCKED_FULLY" ||
                  x.lockStatus === "LOCKED_FULLY" ||
                  x.lockStatus?.typeName === "LOCKED_FULLY" ||
                  x.lockingStatus === "LOCKED_FULLY" ||
                  x.lockState === "LOCKED_FULLY" ||
                  x.lockingReason === "LOCKED_FULLY"),
            )
          ) {
            skip("LOCKED_FULLY");
            continue;
          }
          if (!video && !reading) {
            skip("Unsupported activity");
            continue;
          }
          report(info.name, files.length);
          const discover = (task: Task) => {
            files.push(task);
            report(info.name, files.length);
          };
          const key = encode(id) + "~" + encode(info.id);
          const folder =
            [mod.folder, lesson.folder, info.folder].join("/") + "/";
          const item: (typeof lesson.items)[number] = {
            ...info,
            url: link,
            type: video ? "video" : "reading",
            courseraType: video ? "Lecture" : "Supplement",
            files: {
              video: null,
              readingHtml: null,
              attachments: [],
              subtitles: [],
            },
            unavailableAttachments: [],
          };
          const unavailable = (name: string) => {
            item.unavailableAttachments!.push({
              name,
              reason: "File unavailable",
            });
            stats.unavailableAttachments++;
          };
          if (video) {
            const details = async () =>
              linked(
                await this.optional("onDemandLectureVideos.v1/" + key, {
                  includes: "video",
                  fields:
                    "onDemandVideos.v1(sources,subtitles,subtitlesVtt,subtitlesTxt)",
                }),
                "onDemandVideos.v1",
              )[0] ?? {};
            const v = await details();
            const variants = videoSources(v);
            const selected =
              variants.find((s) => s.height === resolution) ?? variants[0];
            if (!selected) {
              skip("No accessible MP4");
              continue;
            }
            item.files.video = folder + "lecture.mp4";
            discover({
              path: item.files.video,
              remote: {
                url: selected.url,
                refresh: async () => {
                  const fresh = videoSources(await details()).find(
                    (s) => s.height === selected.height,
                  );
                  if (!fresh)
                    throw new DownloadError(
                      "Selected MP4 is no longer available.",
                    );
                  return fresh.url;
                },
              },
            });
            stats.lectures++;
            stats.videos++;
            for (const language of subtitleLangs) {
              const field = v.subtitles?.[language]
                ? "subtitles"
                : "subtitlesVtt";
              const source = v[field]?.[language];
              if (!source) continue;
              const path =
                folder + language + (field === "subtitles" ? ".srt" : ".vtt");
              item.files.subtitles.push({ path, language });
              stats.subtitles++;
              discover({
                path,
                remote: {
                  url: subtitleUrl(source),
                  refresh: async () =>
                    subtitleUrl((await details())[field][language]),
                },
              });
            }
            const assets = await this.assets(key);
            for (const [n, a] of assets.entries()) {
              if (!a.url) {
                unavailable(a.name);
                continue;
              }
              const path = folder + "asset-" + n + "-" + safe(a.name);
              item.files.attachments.push({ name: a.name, path });
              stats.attachments++;
              discover({
                path,
                remote: {
                  url: a.url,
                  refresh: async () =>
                    (await this.assets(key)).find((b) => a.id === b.id)?.url,
                },
                unavailable: () => {
                  item.files.attachments = item.files.attachments.filter(
                    (x) => x.path !== path,
                  );
                  stats.attachments--;
                  unavailable(a.name);
                },
              });
            }
          } else {
            const supplement = await this.optional(
              "onDemandSupplements.v1/" + key,
              {
                includes: "asset",
                fields:
                  "openCourseAssets.v1(typeName),openCourseAssets.v1(definition)",
              },
            );
            const xml = linked(supplement, "openCourseAssets.v1").find(
              (a) => a.typeName === "cml",
            )?.definition?.value;
            if (typeof xml !== "string" || !xml.trim()) {
              skip("Reading unavailable");
              continue;
            }
            item.files.readingHtml = folder + "reading.html";
            discover({ path: item.files.readingHtml, data: renderCml(xml) });
            stats.supplements++;
            stats.readings++;
          }
          lesson.items.push(item);
        }
      }
    }
    if (!files.length) {
      const { modules, lessons, items, locked } = tree.counts;
      throw new DownloadError(
        `No downloadable files found. Raw modules=${modules}, lessons=${lessons}, items=${items}, locked items=${locked}, auth cookie sent=${cookieSent ? "yes" : "no"}. Check enrollment and session access.`,
      );
    }
    return { manifest, files };
  }
}
