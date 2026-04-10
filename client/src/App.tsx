import { useState } from "react";
import "./App.css";

type MediaItem = {
  id: string;
  type: "image" | "video";
  url: string;
};

const apiBase = import.meta.env.VITE_API_URL || "http://localhost:3131/api";

function App() {
  const [url, setUrl] = useState("");
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [message, setMessage] = useState<string>("");

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setStatus("loading");
    setMessage("");
    setMedia([]);

    try {
      const response = await fetch(`${apiBase}/insta`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setStatus("error");
        setMessage(data.message || "Failed to load Instagram media.");
        return;
      }

      setMedia(data.media || []);
      setStatus("success");
      if (!data.media?.length) {
        setMessage("No media found for that Instagram link.");
      }
    } catch (error) {
      setStatus("error");
      setMessage("Unable to reach the downloader service.");
      console.error(error);
    }
  };

  return (
    <main className="app-shell">
      <section className="hero-panel">
        <div>
          <p className="eyebrow">Instagram Downloader</p>
          <h1>Download Instagram images and videos</h1>
          <p className="hero-copy">
            Paste an Instagram reel URL and get the direct video download link.
          </p>
        </div>

        <form className="form-card" onSubmit={handleSubmit}>
          <label htmlFor="instagram-url">Instagram post URL</label>
          <input
            id="instagram-url"
            type="url"
            placeholder="https://www.instagram.com/p/XXXXXXXXX/"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <button type="submit" disabled={status === "loading"}>
            {status === "loading" ? "Fetching…" : "Fetch media"}
          </button>
          {status === "error" && <p className="status status-error">{message}</p>}
          {status === "success" && message && <p className="status status-warning">{message}</p>}
        </form>
      </section>

      <section className="results-panel">
        {media.length > 0 ? (
          <div className="results-grid">
            {media.map((item) => (
              <article key={item.id} className="media-card">
                <div className="media-preview">
                  {item.type === "video" ? (
                    <video
                      src={item.url.startsWith("data:") ? item.url : `${apiBase}/proxy?url=${encodeURIComponent(item.url)}`}
                      controls
                      preload="metadata"
                    />
                  ) : (
                    <img
                      src={item.url.startsWith("data:") ? item.url : `${apiBase}/proxy?url=${encodeURIComponent(item.url)}`}
                      alt="Instagram media preview"
                    />
                  )}
                </div>
                <div className="media-actions">
                  <span className="media-type">{item.type.toUpperCase()}</span>
                  {item.url.startsWith("data:") ? (
                    <a
                      className="download-button"
                      href={item.url}
                      download={`instagram-media.${item.type === "video" ? "mp4" : "png"}`}
                    >
                      Download
                    </a>
                  ) : (
                    <a
                      className="download-button"
                      href={`${apiBase}/download?url=${encodeURIComponent(item.url)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Download
                    </a>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <p>Enter a post URL to preview and download Instagram media.</p>
          </div>
        )}
      </section>
    </main>
  );
}

export default App;
