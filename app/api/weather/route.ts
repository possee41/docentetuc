import { loadWeatherSnapshot } from "@/lib/weather";

export const dynamic = "force-dynamic";

// Fixed reference weather for San Miguel de Tucumán. No account, GPS or private data is read.
export async function GET() {
  try {
    const payload = await loadWeatherSnapshot();
    return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "No pudimos consultar el clima." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
