import dotenv from "dotenv";
import { Request, Response } from "express";
// @ts-ignore
import { igdl } from "priyansh-ig-downloader";
import axios from "axios";
import * as cheerio from "cheerio";
import puppeteer from "puppeteer";

dotenv.config();

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

interface MediaItem {
  id: string;
  type: "image" | "video";
  url: string;
  mimeType?: string;
}

const normalizeUrl = (url: string) => {
  let sanitized = url.trim();
  if (!/^https?:\/\//i.test(sanitized)) {
    sanitized = `https://${sanitized}`;
  }
  // Remove query parameters that might cause issues
  const urlObj = new URL(sanitized);
  return `${urlObj.origin}${urlObj.pathname}`;
};

const INSTAGRAM_SESSIONID = process.env.INSTAGRAM_SESSIONID;
const INSTAGRAM_DS_USER_ID = process.env.INSTAGRAM_DS_USER_ID;
const INSTAGRAM_CSRFTOKEN = process.env.INSTAGRAM_CSRFTOKEN;

const authCookie = [
  INSTAGRAM_SESSIONID ? `sessionid=${INSTAGRAM_SESSIONID}` : null,
  INSTAGRAM_DS_USER_ID ? `ds_user_id=${INSTAGRAM_DS_USER_ID}` : null,
  INSTAGRAM_CSRFTOKEN ? `csrftoken=${INSTAGRAM_CSRFTOKEN}` : null,
]
  .filter(Boolean)
  .join("; ");

const headers = {
  "User-Agent": USER_AGENT,
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  ...(authCookie ? { Cookie: authCookie } : {}),
};

const fetchWithIgDownloader = async (url: string): Promise<MediaItem[]> => {
  try {
    console.log("🎯 Trying priyansh-ig-downloader for URL:", url);
    const result = await igdl(url);

    if (result && result.data && result.data.length > 0) {
      console.log("✅ ig-downloader found", result.data.length, "items");

      const media: MediaItem[] = result.data.map((item: any, index: number) => {
        console.log(`📹 Item ${index}:`, {
          url: item.url?.substring(0, 100) + "...",
          type: item.type,
          quality: item.quality
        });

        return {
          id: item.url || `ig-${index}`,
          type: item.type === 'video' ? 'video' : 'image',
          url: item.url
        };
      });

      // Filter for videos only and validate URLs
      const videos = media.filter(item => item.type === 'video');
      console.log("🎬 Found", videos.length, "videos from ig-downloader");

      return videos;
    }

    console.log("❌ ig-downloader returned no data");
    return [];
  } catch (error) {
    console.log("❌ ig-downloader failed:", error instanceof Error ? error.message : error);
    return [];
  }
};

const parseMediaFromHtml = (html: string): MediaItem[] => {
  console.log("HTML length:", html.length, "contains _sharedData:", html.includes("_sharedData"));
  const $ = cheerio.load(html);
  const media = new Map<string, MediaItem>();

  const addMedia = (item: MediaItem) => {
    if (!item.url) return;
    if (!media.has(item.url)) {
      media.set(item.url, item);
    }
  };

  const addMeta = (property: string, type: "image" | "video") => {
    const value =
      $(`meta[property="${property}"]`).attr("content") ||
      $(`meta[name="${property}"]`).attr("content");
    if (value) {
      console.log("Found meta", property, ":", value.substring(0, 100) + "...");
      addMedia({ id: `${property}:${value}`, type, url: value });
    }
  };

  addMeta("og:video", "video");
  addMeta("og:video:secure_url", "video");
  addMeta("twitter:player:stream", "video");

  const videoTag = $("video[src]").attr("src");
  if (videoTag) {
    console.log("Found video tag src:", videoTag.substring(0, 100) + "...");
    addMedia({ id: `video:${videoTag}`, type: "video", url: videoTag });
  }

  // Look for different sharedData patterns
  const sharedDataPatterns = [
    /window\._sharedData\s*=\s*({.+?});\s*<\//s,
    /window\.__additionalDataLoaded\s*\(\s*['"]\w+['"]\s*,\s*({.+?})\s*\)/s,
    /"require"\s*:\s*\[\s*\[\s*"RelayPrefetchedStreamCache"\s*,\s*"(.+?)"\s*,\s*({.+?})\s*\]\s*\]/s
  ];

  for (const pattern of sharedDataPatterns) {
    const match = html.match(pattern);
    if (match) {
      try {
        const data = JSON.parse(match[1]);
        console.log("Found data with pattern, keys:", Object.keys(data || {}));

        // Try different data structures
        const possibleData = [
          data?.graphql?.shortcode_media,
          data?.items?.[0],
          data?.data?.shortcode_media,
          data?.data?.items?.[0],
          data?.shortcode_media,
          data
        ];

        for (const postData of possibleData) {
          if (postData && typeof postData === 'object') {
            console.log("Checking postData, has video_url:", !!postData.video_url, "is_video:", postData.is_video);

            if (postData.video_url && postData.is_video) {
              addMedia({ id: postData.video_url, type: "video", url: postData.video_url });
            }
            if (postData.display_url) {
              addMedia({ id: postData.display_url, type: "image", url: postData.display_url });
            }
          }
        }
      } catch (error) {
        console.log("Failed to parse data pattern:", error instanceof Error ? error.message : error);
      }
    }
  }

  const result = Array.from(media.values());
  console.log("HTML parsing found", result.length, "media items");
  return result;
};

const parseInstagramJson = (data: any): MediaItem[] => {
  console.log("Parsing JSON data, type:", typeof data, "keys:", Object.keys(data || {}));
  const media = new Map<string, MediaItem>();
  const addMedia = (item: MediaItem) => {
    if (!item.url) return;
    if (!media.has(item.url)) {
      media.set(item.url, item);
    }
  };

  const postPage =
    data?.graphql?.shortcode_media ||
    data?.items?.[0] ||
    data?.data?.shortcode_media ||
    data?.data?.items?.[0] ||
    data?.shortcode_media ||
    data;

  console.log("Found postPage:", !!postPage, "is_video:", postPage?.is_video, "video_url:", !!postPage?.video_url);

  if (!postPage) {
    return [];
  }

  const addMediaFromNode = (node: any, index: number) => {
    if (!node) return;
    console.log("Processing node:", index, "is_video:", node.is_video, "video_url:", !!node.video_url, "display_url:", !!node.display_url);
    if (node.is_video && node.video_url) {
      addMedia({ id: `video:${node.video_url}`, type: "video", url: node.video_url });
    } else if (node.display_url) {
      addMedia({ id: `image:${node.display_url}`, type: "image", url: node.display_url });
    } else if (node.thumbnail_src) {
      addMedia({ id: `image:${node.thumbnail_src}`, type: "image", url: node.thumbnail_src });
    }
  };

  if (postPage.edge_sidecar_to_children?.edges?.length) {
    postPage.edge_sidecar_to_children.edges.forEach((edge: any, index: number) => addMediaFromNode(edge?.node, index));
  } else {
    addMediaFromNode(postPage, 0);
  }

  const result = Array.from(media.values());
  console.log("Parsed", result.length, "media items");
  return result;
};

const fetchInstagramJson = async (url: string): Promise<MediaItem[]> => {
  try {
    const jsonUrl = new URL(url);
    // Try different API parameters
    const apiUrls = [
      { url: jsonUrl.toString() + '?__a=1&__d=dis', desc: 'standard API' },
      { url: jsonUrl.toString() + '?__a=1', desc: 'simple API' },
      { url: jsonUrl.toString(), desc: 'plain URL' },
      // Try oEmbed API
      { url: `https://api.instagram.com/oembed/?url=${encodeURIComponent(jsonUrl.toString())}`, desc: 'oEmbed API' }
    ];

    for (const api of apiUrls) {
      try {
        console.log("🔗 Trying", api.desc, ":", api.url);
        const response = await axios.get(api.url, {
          headers: {
            ...headers,
            'Accept': 'application/json, text/plain, */*',
          },
          timeout: 30000
        });

        const media = parseInstagramJson(response.data);
        if (media.length > 0) {
          console.log(`✅ ${api.desc} returned ${media.length} media items`);
          return media;
        }
      } catch (error) {
        console.log(`❌ ${api.desc} failed:`, error instanceof Error ? error.message : error);
      }
    }

    return [];
  } catch (error) {
    console.log("❌ JSON API completely failed:", error instanceof Error ? error.message : error);
    return [];
  }
};

const getMediaWithPuppeteer = async (url: string): Promise<MediaItem[]> => {
  let browser;

  try {
    browser = await puppeteer.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-blink-features=AutomationControlled",
      ],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("Puppeteer launch failed, skipping browser fallback:", message);
    return [];
  }

  try {
    const page = await browser.newPage();
    await page.setUserAgent(USER_AGENT);
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

    if (INSTAGRAM_SESSIONID) {
      await page.setCookie({
        name: "sessionid",
        value: INSTAGRAM_SESSIONID,
        domain: ".instagram.com",
        path: "/",
        secure: true,
        httpOnly: true,
      });
      if (INSTAGRAM_DS_USER_ID) {
        await page.setCookie({
          name: "ds_user_id",
          value: INSTAGRAM_DS_USER_ID,
          domain: ".instagram.com",
          path: "/",
          secure: true,
          httpOnly: true,
        });
      }
      if (INSTAGRAM_CSRFTOKEN) {
        await page.setCookie({
          name: "csrftoken",
          value: INSTAGRAM_CSRFTOKEN,
          domain: ".instagram.com",
          path: "/",
          secure: true,
          httpOnly: false,
        });
      }
      console.log("🔐 Instagram session cookie applied to Puppeteer");
    }

    const videoUrls = new Set<string>();

    // Intercept requests to modify headers for better video quality
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const headers = {
        ...request.headers(),
        'Accept': 'video/mp4,video/*,*/*',
        'Accept-Encoding': 'identity', // Prevent compression
        'Range': 'bytes=0-', // Request full file
      };
      request.continue({ headers });
    });

    // Intercept network requests to capture video URLs
    page.on('response', (response) => {
      const url = response.url();
      const contentType = response.headers()['content-type'] || '';
      const contentLength = response.headers()['content-length'];

      // Capture ALL video-related URLs for debugging
      const isVideoRelated = (
        contentType.includes('video/') ||
        url.includes('.mp4') ||
        url.includes('video') ||
        url.includes('reel') ||
        url.includes('cdninstagram.com')
      ) && url.includes('instagram');

      if (isVideoRelated) {
        const sizeKB = contentLength ? Math.round(parseInt(contentLength) / 1024) : 'unknown';
        console.log("VIDEO-RELATED URL:", url.substring(0, 200) + "...", "Size:", sizeKB + "KB", "Content-Type:", contentType);

        // Only add actual MP4 files that are reasonably sized
        if (url.includes('.mp4') && (!contentLength || parseInt(contentLength) > 100000)) { // >100KB for actual videos
          console.log("Adding video URL to results:", url.substring(0, 100) + "...");
          videoUrls.add(url);
        }
      }
    });

    await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
    await new Promise((resolve) => setTimeout(resolve, 10000)); // Wait longer for video to load

    // Try to scroll and wait for dynamic content
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight / 2);
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));

    // Try clicking play button if it exists
    try {
      await page.evaluate(() => {
        const playButton = document.querySelector('button[aria-label*="play" i], button[aria-label*="Play" i], svg[aria-label*="play" i], button[data-testid*="play"], button[role="button"]');
        if (playButton) {
          (playButton as HTMLElement).click();
          console.log("Clicked play button");
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } catch (e) {
      console.log("Could not click play button:", e);
    }

    // Try to force video loading by waiting for video elements to have src
    try {
      await page.waitForFunction(() => {
        const videos = document.querySelectorAll('video');
        return Array.from(videos).some(video => video.src && video.src.includes('.mp4'));
      }, { timeout: 15000 });

      console.log("✅ Video elements detected with MP4 sources");
    } catch (e) {
      console.log("⚠️ No video elements with MP4 sources found within timeout");
    }

    const extracted = await page.evaluate(() => {
      const items: Array<{ type: string; url: string; quality?: string }> = [];

      // First, check for video URLs in meta tags
      const metaSelectors = [
        'meta[property="og:video"]',
        'meta[property="og:video:secure_url"]',
        'meta[name="twitter:player:stream"]',
        'meta[property="og:video:url"]'
      ];

      metaSelectors.forEach(selector => {
        const meta = document.querySelector(selector);
        if (meta) {
          const url = meta.getAttribute('content');
          if (url && url.includes('.mp4')) {
            console.log(`🎯 Found video in meta ${selector}:`, url.substring(0, 100) + '...');
            items.push({ type: "video", url, quality: "meta-tag" });
          }
        }
      });

      // Look for video URLs in all script tags (more comprehensive)
      const scripts = Array.from(document.querySelectorAll("script")).map(script => script.textContent || '').join('\n');

      // Extract video URLs using multiple patterns
      const videoPatterns = [
        /"video_url"[\s]*:[\s]*"([^"]+\.mp4[^"]*)"/g,
        /'video_url'[\s]*:[\s]*'([^']+\.mp4[^']*)'/g,
        /video_url["\s]*:[\s]*["']([^"']+\.mp4[^"']*)["']/g,
        /https:\/\/[^"'\s]*\.mp4[^"'\s]*/g
      ];

      const foundUrls = new Set<string>();

      videoPatterns.forEach(pattern => {
        let match;
        while ((match = pattern.exec(scripts)) !== null) {
          const url = match[1] || match[0];
          if (url.includes('.mp4') && url.includes('cdninstagram.com') && !foundUrls.has(url)) {
            foundUrls.add(url);
            console.log("📹 Found video URL in script:", url.substring(0, 100) + "...");
          }
        }
      });

      // Convert found URLs to items
      foundUrls.forEach(url => {
        items.push({ type: "video", url, quality: "script-extracted" });
      });

      // Also check for video elements as backup
      const videos = Array.from(document.querySelectorAll("video")).map((video, index) => {
        const src = (video as HTMLVideoElement).src;
        if (src && src.includes('.mp4') && src.includes('cdninstagram.com')) {
          console.log(`🎬 Video element ${index} src:`, src.substring(0, 100) + "...");
          return { type: "video", url: src, quality: "video-element" };
        }
        return null;
      }).filter(Boolean) as Array<{ type: string; url: string; quality: string }>;

      const allItems = items.concat(videos);

      // Sort by quality preference and remove duplicates
      const qualityOrder = { "meta-tag": 4, "script-extracted": 3, "video-element": 2, "source": 1, "meta": 0 };
      const sorted = allItems.sort((a, b) => (qualityOrder[b.quality as keyof typeof qualityOrder] || 0) - (qualityOrder[a.quality as keyof typeof qualityOrder] || 0));

      console.log(`📹 Page evaluation found ${sorted.length} video URLs`);
      sorted.forEach((item, index) => {
        console.log(`🎬 Video ${index}: ${item.url.substring(0, 150)}... (quality: ${item.quality})`);
      });

      return sorted.filter((item, index, arr) =>
        arr.findIndex(i => i.url === item.url) === index // Remove duplicates
      );
    });

    // Add captured network video URLs
    videoUrls.forEach((url) => {
      extracted.push({ type: "video", url, quality: "network" });
    });

    console.log("Puppeteer extracted", extracted.length, "items, network URLs:", videoUrls.size);
    console.log("Video qualities found:", extracted.map(item => `${item.quality}: ${item.url.substring(0, 50)}...`).join(', '));

    return extracted.map((item) => ({ id: item.url, type: item.type as "video" | "image", url: item.url }));
  } finally {
    if (browser) {
      await browser.close();
    }
  }
};

const getExtension = (url: string, contentType: string) => {
  const match = url.match(/\.([a-z0-9]+)(?:[?&].*)?$/i);
  if (match) return match[1].toLowerCase();

  if (contentType.includes("video/mp4")) return "mp4";
  if (contentType.includes("image/jpeg")) return "jpg";
  if (contentType.includes("image/png")) return "png";
  if (contentType.includes("image/webp")) return "webp";
  if (contentType.includes("image/gif")) return "gif";
  return "bin";
};

const onlyVideos = (items: MediaItem[]) => items.filter((item) => item.type === "video");

const validateVideoUrl = async (url: string): Promise<boolean> => {
  try {
    console.log("🔍 Validating video URL:", url.substring(0, 150) + "...");
    const response = await axios.head(url, {
      headers: {
        ...headers,
        'Range': 'bytes=0-1023', // Only request first 1KB to check if valid
      },
      timeout: 10000,
    });

    const contentType = response.headers['content-type'] || '';
    const contentLength = response.headers['content-length'];
    const sizeKB = contentLength ? Math.round(parseInt(contentLength) / 1024) : 0;

    console.log(`✅ Validation result - Content-Type: ${contentType}, Size: ${sizeKB}KB, Status: ${response.status}`);

    // More strict validation for videos
    const isValidVideo = contentType.includes('video/mp4') && sizeKB > 500; // Must be MP4 and >500KB for real videos
    console.log(`🎥 Video validation: ${isValidVideo ? 'PASS' : 'FAIL'}`);

    return isValidVideo;
  } catch (error) {
    console.log("❌ URL validation failed:", error instanceof Error ? error.message : error);
    return false;
  }
};

const prioritizeVideos = (media: MediaItem[]): MediaItem[] => {
  // Sort videos by quality indicators in URL (higher resolution first)
  return media.sort((a, b) => {
    const aUrl = a.url.toLowerCase();
    const bUrl = b.url.toLowerCase();

    // Prefer URLs with higher resolution indicators
    const qualityIndicators = ['1080', '720', '480', '360', '240'];
    const aQuality = qualityIndicators.find(q => aUrl.includes(q)) || '';
    const bQuality = qualityIndicators.find(q => bUrl.includes(q)) || '';

    if (aQuality !== bQuality) {
      return qualityIndicators.indexOf(bQuality) - qualityIndicators.indexOf(aQuality);
    }

    // Prefer longer URLs (often indicate full quality)
    return b.url.length - a.url.length;
  });
};

export const InstaController = async (req: Request, res: Response) => {
  try {
    const url = req.body.url;

    if (!url || typeof url !== "string") {
      return res.status(400).json({ success: false, message: "Instagram URL is required." });
    }

    const normalizedUrl = normalizeUrl(url);
    console.log("🎯 Processing URL:", normalizedUrl);

    // Try the dedicated Instagram downloader first
    let media = await fetchWithIgDownloader(normalizedUrl);

    if (media.length === 0) {
      console.log("🔄 ig-downloader failed, trying JSON API...");
      media = onlyVideos(await fetchInstagramJson(normalizedUrl));
      console.log("📊 After JSON API:", media.length, "videos");
    }

    if (media.length === 0) {
      console.log("🔄 JSON API failed, trying HTML parsing...");
      try {
        const response = await axios.get(normalizedUrl, { headers, timeout: 60000 });
        const allMedia = parseMediaFromHtml(response.data);
        media = onlyVideos(allMedia);
        console.log("📄 After HTML parsing:", media.length, "videos from", allMedia.length, "total media");
      } catch (error) {
        console.warn("⚠️ HTML fetch failed, falling back to Puppeteer", error instanceof Error ? error.message : error);
      }
    }

    if (media.length === 0) {
      console.log("🔄 HTML parsing failed, trying Puppeteer...");
      const allMedia = await getMediaWithPuppeteer(normalizedUrl);
      media = onlyVideos(allMedia);
      console.log("🤖 After Puppeteer:", media.length, "videos from", allMedia.length, "total media");
    }

    if (media.length === 0) {
      console.log("No videos found for URL:", normalizedUrl);
      return res.status(404).json({ success: false, message: "No Instagram reel video found." });
    }

    // Prioritize higher quality videos
    media = prioritizeVideos(media);

    // Validate video URLs to ensure they're actually working
    console.log("🔍 Validating", media.length, "video URLs...");
    const validatedMedia = [];
    for (const item of media) {
      // For ig-downloader results, be less strict since the package should provide valid URLs
      if (item.url.includes('cdninstagram.com') || item.url.includes('.mp4')) {
        const isValid = await validateVideoUrl(item.url);
        if (isValid) {
          validatedMedia.push(item);
          console.log("✅ Validated video URL:", item.url.substring(0, 150) + "...");
        } else {
          console.log("❌ Rejected invalid video URL:", item.url.substring(0, 150) + "...");
        }
      } else {
        // For other sources, still validate but be more lenient
        validatedMedia.push(item);
        console.log("⚠️ Added unvalidated URL (from ig-downloader):", item.url.substring(0, 150) + "...");
      }
    }

    if (validatedMedia.length === 0) {
      console.log("No valid videos found after validation");
      return res.status(404).json({ success: false, message: "No valid Instagram reel video found." });
    }

    console.log("Returning", validatedMedia.length, "validated videos, top quality:", validatedMedia[0]?.url.substring(0, 100) + "...");
    return res.status(200).json({ success: true, media: validatedMedia });
  } catch (error: any) {
    console.error("Controller error:", error);
    return res.status(500).json({ success: false, message: "Downloader failed." });
  }
};

const parseDataUri = (dataUri: string) => {
  const match = dataUri.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s);
  if (!match) {
    throw new Error("Invalid data URI");
  }

  const mime = match[1] || "application/octet-stream";
  const isBase64 = dataUri.includes(";base64,");
  const raw = match[2] || "";
  const buffer = isBase64 ? Buffer.from(raw, "base64") : Buffer.from(decodeURIComponent(raw), "utf-8");

  return { mime, buffer };
};

export const ProxyController = async (req: Request, res: Response) => {
  try {
    const sourceUrl = String(req.query.url);

    if (!sourceUrl) {
      return res.status(400).send("No URL");
    }

    console.log("🎥 Proxying:", sourceUrl);

    const response = await axios.get(sourceUrl, {
      responseType: "stream",
      headers: {
        "User-Agent": USER_AGENT,
        Referer: "https://www.instagram.com/",
        Origin: "https://www.instagram.com",
        Accept: "*/*",
        "Accept-Encoding": "identity",
        Range: req.headers.range || "bytes=0-",
      },
      maxRedirects: 5,
      validateStatus: () => true, // 🔥 IMPORTANT
    });

    // 🔥 Forward status (200 or 206)
    res.status(response.status);

    // 🔥 Forward ALL important headers
    const headersToForward = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
    ];

    headersToForward.forEach((header) => {
      const value = response.headers[header];
      if (value) {
        res.setHeader(header, value);
      }
    });

    // Ensure range support
    res.setHeader("Accept-Ranges", "bytes");

    // Disable caching
    res.setHeader("Cache-Control", "no-cache");

    response.data.pipe(res);
  } catch (err) {
    console.error("❌ Proxy error:", err);
    res.status(500).send("Proxy failed");
  }
};

export const DownloadController = async (req: Request, res: Response) => {
  try {
    const sourceUrl = String(req.query.url || "").trim();
    if (!sourceUrl) {
      return res.status(400).json({ success: false, message: "Download url is required." });
    }

    console.log("Downloading from URL:", sourceUrl.substring(0, 100) + "...");

    if (sourceUrl.startsWith("data:")) {
      const { mime, buffer } = parseDataUri(sourceUrl);
      const extension = getExtension(sourceUrl, mime);
      res.setHeader("Content-Type", mime);
      res.setHeader("Content-Disposition", `attachment; filename="instagram-media.${extension}"`);
      return res.send(buffer);
    }

    const response = await axios.get(sourceUrl, {
      responseType: "stream",
      headers: {
        ...headers,
        Referer: "https://www.instagram.com/",
        "User-Agent": USER_AGENT,
        "Accept": "video/mp4,video/*,*/*",
      },
      timeout: 120000, // Increased timeout for video downloads
      maxRedirects: 5,
    });

    const contentType = response.headers["content-type"] || "application/octet-stream";
    const contentLength = response.headers["content-length"];
    const extension = getExtension(sourceUrl, contentType);

    console.log("Download response - Content-Type:", contentType, "Content-Length:", contentLength, "Extension:", extension);

    // Check if we got a valid video response
    if (!contentType.includes('video/') && !sourceUrl.includes('.mp4')) {
      console.error("Invalid content type for video download:", contentType);
      return res.status(400).json({ success: false, message: "URL does not point to a valid video file." });
    }

    if (contentLength && parseInt(contentLength) < 1000) {
      console.error("Video file too small:", contentLength, "bytes");
      return res.status(400).json({ success: false, message: "Video file appears to be corrupted or too small." });
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename="instagram-reel.${extension}"`);
    if (contentLength) {
      res.setHeader("Content-Length", contentLength);
    }

    response.data.pipe(res);
  } catch (error: any) {
    console.error("Download error:", error instanceof Error ? error.message : error);
    if (error.response) {
      console.error("Response status:", error.response.status, "headers:", error.response.headers);
    }
    return res.status(500).json({ success: false, message: "Could not download file." });
  }
};