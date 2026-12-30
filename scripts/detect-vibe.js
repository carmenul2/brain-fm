import fs from "node:fs/promises";
import path from "node:path";

const WEEKS_PATH = path.resolve("data/weeks.json");
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

if (!GEMINI_API_KEY) {
  console.error("Lipsește GEMINI_API_KEY în variabilele de mediu.");
  process.exit(1);
}

async function fetchItunesInfo(artist, title) {
  const normalize = (s = "") =>
    s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

  const mainArtist = artist.split(/,|&|feat\.?|ft\.?/i)[0].trim();
  const cleanTitle = title.replace(/['’"]/g, "").trim();
  const targetArtist = normalize(mainArtist);
  const targetTitle = normalize(cleanTitle);

  const queries = [
    `${artist} ${title}`,
    `${mainArtist} ${cleanTitle}`,
    `${mainArtist}`
  ];

  for (const q of queries) {
    for (const country of ["RO", "US"]) {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&country=${country}&entity=song&limit=10`;
      const res = await fetch(url);
      if (!res.ok) continue;

      const data = await res.json();
      const results = data.results || [];
      const match = results.find((r) => {
        const rArtist = normalize(r.artistName);
        const rTitle = normalize(r.trackName);
        return (
          (rArtist.includes(targetArtist) || targetArtist.includes(rArtist)) &&
          (rTitle.includes(targetTitle) || targetTitle.includes(rTitle))
        );
      });

      if (match) {
        return {
          cover: match.artworkUrl100?.replace("100x100bb", "600x600bb") || "",
          genre: match.primaryGenreName || "",
          year: match.releaseDate ? match.releaseDate.slice(0, 4) : "",
          previewUrl: match.previewUrl || "",
          itunesUrl: match.trackViewUrl || ""
        };
      }
    }
  }

  return null;
}

async function detectVibeWithGemini(track, meta, retries = 3) {
  const prompt = `
Analizează această melodie și întoarce DOAR un obiect JSON valid (fără markdown, fără explicații extra).

Artist: ${track.artist}
Titlu: ${track.title}
Gen (iTunes): ${meta?.genre || "necunoscut"}
An: ${meta?.year || "necunoscut"}
Nota mea: ${track.note || "fără notă"}

Formatul exact al JSON-ului:
{
  "vibe": "2-3 cuvinte (ex: Late Night Drive, Dreamy Indie, Raw Energy)",
  "emoji": "un singur emoji potrivit",
  "accentColor": "cod hex vibrant pe fundal închis (ex: #5b7cfa)",
  "energy": 75,
  "mood": "scurt în română (ex: nostalgic și cinematic)",
  "oneLiner": "o propoziție scurtă și expresivă în română despre atmosfera piesei"
}
`.trim();

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

  for (let attempt = 1; attempt <= retries; attempt++) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.7,
          responseMimeType: "application/json"
        }
      })
    });

    if (res.ok) {
      const data = await res.json();
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) throw new Error("Răspuns gol de la Gemini.");
      return JSON.parse(rawText);
    }

    const errText = await res.text();
    const isTemporary = res.status === 503 || res.status === 429;
    if (isTemporary && attempt < retries) {
      const waitMs = attempt * 4000;
      console.log(`Server ocupat (${res.status}). Reîncerc în ${waitMs / 1000}s...`);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }

    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }
}

async function main() {
  const raw = await fs.readFile(WEEKS_PATH, "utf-8");
  const weeks = JSON.parse(raw);
  let updatedCount = 0;

  for (const week of weeks) {
    for (const track of week.tracks) {
      if (track.vibeData && track.cover) continue;

      console.log(`Analizez: ${track.artist} - ${track.title}...`);
      const meta = await fetchItunesInfo(track.artist, track.title);

      if (meta) {
        track.cover = track.cover || meta.cover;
        track.genre = track.genre || meta.genre;
        track.year = track.year || meta.year;
        track.previewUrl = track.previewUrl || meta.previewUrl;
        if (!track.link && meta.itunesUrl) track.link = meta.itunesUrl;
      }

      track.vibeData = await detectVibeWithGemini(track, meta);
      updatedCount++;
    }
  }

  if (updatedCount > 0) {
    await fs.writeFile(WEEKS_PATH, JSON.stringify(weeks, null, 2) + "\n", "utf-8");
    console.log(`Gata! Am actualizat ${updatedCount} melodii.`);
  } else {
    console.log("Toate melodiile au deja vibe-ul detectat.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
