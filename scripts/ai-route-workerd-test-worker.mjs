import { POST } from "../app/api/ai/chat/route.ts";

const worker = {
  async fetch(request) {
    const mode = request.headers.get("x-synthetic-provider-mode") || "success";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input) === "https://api.openai.com/v1/responses") {
        if (mode === "failure") return Response.json({ error: { message: "synthetic provider unavailable" } }, { status: 503 });
        return Response.json({ output_text: "Respuesta del proveedor simulado en Workerd" });
      }
      return originalFetch(input, init);
    };
    try { return await POST(request); }
    finally { globalThis.fetch = originalFetch; }
  },
};

export default worker;
