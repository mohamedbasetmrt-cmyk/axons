import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const VOICE_SERVER_URL = "http://aivision.tail7c1d28.ts.net:8000";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Client-Info, Apikey",
};

async function handleHealthCheck() {
  try {
    const response = await fetch(`${VOICE_SERVER_URL}/health`);
    const data = await response.json();
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({ error: "Server unreachable", details: String(error) }),
      {
        status: 503,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
}

async function handleTtsRequest(req: Request) {
  try {
    const body = await req.json();
    const response = await fetch(`${VOICE_SERVER_URL}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const audioData = await response.arrayBuffer();
    return new Response(audioData, {
      status: response.status,
      headers: {
        ...corsHeaders,
        "Content-Type": "audio/wav",
      },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: String(error) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 200,
      headers: corsHeaders,
    });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace("/functions/v1/voice-proxy", "");

  if (path === "/health") {
    return handleHealthCheck();
  }

  if (path === "/tts" && req.method === "POST") {
    return handleTtsRequest(req);
  }

  return new Response(JSON.stringify({ error: "Not found" }), {
    status: 404,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
