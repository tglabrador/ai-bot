"""A small web chat bot powered by Claude.

Run:  python app.py   then open http://localhost:5000
"""

import anthropic
from dotenv import load_dotenv
from flask import Flask, Response, render_template, request

load_dotenv()  # reads ANTHROPIC_API_KEY from .env if present

app = Flask(__name__)
client = anthropic.Anthropic()

MODEL = "claude-opus-5-5"
SYSTEM_PROMPT = (
    "You are a friendly, helpful assistant chatting on a web page. "
    "Keep answers clear and reasonably short unless the user asks for detail."
)


@app.route("/")
def index():
    return render_template("index.html")


@app.post("/chat")
def chat():
    # The browser keeps the conversation and sends all of it each time.
    history = request.get_json(force=True).get("messages", [])
    messages = [
        {"role": m["role"], "content": str(m["content"])}
        for m in history
        if m.get("role") in ("user", "assistant") and m.get("content")
    ]
    if not messages or messages[-1]["role"] != "user":
        return Response("Send a message first.", status=400)

    def generate():
        try:
            with client.beta.messages.stream(
                model=MODEL,
                max_tokens=64000,
                system=SYSTEM_PROMPT,
                messages=messages,
                output_config={"effort": "low"},  # chat: fast and cheap
                # If Claude declines for safety reasons, retry on a fallback model.
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            ) as stream:
                for text in stream.text_stream:
                    yield text
                if stream.get_final_message().stop_reason == "refusal":
                    yield "\n\n(Sorry, I can't help with that one.)"
        except (anthropic.AuthenticationError, TypeError):
            # TypeError = no key set at all; AuthenticationError = key is wrong.
            yield "[Error] No valid API key. Put ANTHROPIC_API_KEY in the .env file and restart."
        except anthropic.RateLimitError:
            yield "[Error] Too many requests right now. Wait a moment and try again."
        except anthropic.APIStatusError as e:
            yield f"[Error] The API returned {e.status_code}: {e.message}"
        except anthropic.APIConnectionError:
            yield "[Error] Could not reach the API. Check your internet connection."

    return Response(generate(), mimetype="text/plain; charset=utf-8")


if __name__ == "__main__":
    app.run(debug=True, port=5000)
