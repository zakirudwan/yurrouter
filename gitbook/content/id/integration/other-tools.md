# Tool Lainnya

YurRouter kompatibel dengan tool apa pun yang mendukung format OpenAI API. Panduan ini membahas pola integrasi umum untuk berbagai tool dan aplikasi kustom.

## Ringkasan

YurRouter menyediakan endpoint API yang kompatibel dengan OpenAI dan berfungsi dengan:
- Skrip dan aplikasi kustom
- Klien API dan tool pengujian
- Tool CLI dan utilitas
- Integrasi pihak ketiga
- Framework pengembangan

## Pola Pengaturan Umum

Tool apa pun yang kompatibel dengan OpenAI dapat terhubung ke YurRouter menggunakan pengaturan berikut:

**YurRouter Lokal:**
```
Base URL: http://localhost:20129/v1
API Key: your-api-key-from-dashboard
Model: any YurRouter model (cc/*, cx/*, glm/*, etc.)
```

**YurRouter Cloud:**
```
Base URL: http://localhost:20129/v1
API Key: your-api-key-from-dashboard
Model: any YurRouter model (cc/*, cx/*, glm/*, etc.)
```

## Model yang Tersedia

### Model Claude (Anthropic)
- `cc/claude-opus-4-5-20251101`
- `cc/claude-sonnet-4-20250514`
- `cc/claude-haiku-4-20250514`

### Model DeepSeek
- `cx/deepseek-chat`
- `cx/deepseek-reasoner`

### Model GLM (Zhipu AI)
- `glm/glm-4-plus`
- `glm/glm-4-flash`

## Contoh Integrasi

### Python dengan OpenAI SDK

```python
from openai import OpenAI

client = OpenAI(
    api_key="your-api-key-from-dashboard",
    base_url="http://localhost:20129/v1"
)

response = client.chat.completions.create(
    model="cc/claude-sonnet-4-20250514",
    messages=[
        {"role": "user", "content": "Hello, how are you?"}
    ]
)

print(response.choices[0].message.content)
```

### Node.js dengan OpenAI SDK

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "your-api-key-from-dashboard",
  baseURL: "http://localhost:20129/v1"
});

const response = await client.chat.completions.create({
  model: "cc/claude-sonnet-4-20250514",
  messages: [
    { role: "user", content: "Hello, how are you?" }
  ]
});

console.log(response.choices[0].message.content);
```

### Perintah cURL

```bash
curl http://localhost:20129/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-api-key-from-dashboard" \
  -d '{
    "model": "cc/claude-sonnet-4-20250514",
    "messages": [
      {"role": "user", "content": "Hello, how are you?"}
    ]
  }'
```

### Klien HTTP (Postman, Insomnia)

**Request:**
```
POST http://localhost:20129/v1/chat/completions
```

**Headers:**
```
Content-Type: application/json
Authorization: Bearer your-api-key-from-dashboard
```

**Body:**
```json
{
  "model": "cc/claude-sonnet-4-20250514",
  "messages": [
    {"role": "user", "content": "Hello, how are you?"}
  ],
  "temperature": 0.7,
  "max_tokens": 1000
}
```

### Integrasi LangChain

```python
from langchain.chat_models import ChatOpenAI
from langchain.schema import HumanMessage

llm = ChatOpenAI(
    model_name="cc/claude-sonnet-4-20250514",
    openai_api_key="your-api-key-from-dashboard",
    openai_api_base="http://localhost:20129/v1",
    temperature=0.7
)

messages = [HumanMessage(content="Explain quantum computing")]
response = llm(messages)
print(response.content)
```

### Integrasi LlamaIndex

```python
from llama_index.llms import OpenAI

llm = OpenAI(
    model="cc/claude-sonnet-4-20250514",
    api_key="your-api-key-from-dashboard",
    api_base="http://localhost:20129/v1"
)

response = llm.complete("What is machine learning?")
print(response.text)
```

## Contoh Skrip Kustom

### Skrip Pemrosesan Batch

```python
import openai
import json

openai.api_key = "your-api-key-from-dashboard"
openai.api_base = "http://localhost:20129/v1"

def process_batch(prompts, model="cx/deepseek-chat"):
    results = []
    for prompt in prompts:
        response = openai.ChatCompletion.create(
            model=model,
            messages=[{"role": "user", "content": prompt}]
        )
        results.append({
            "prompt": prompt,
            "response": response.choices[0].message.content
        })
    return results

prompts = [
    "Explain AI in one sentence",
    "What is machine learning?",
    "Define neural networks"
]

results = process_batch(prompts)
print(json.dumps(results, indent=2))
```

### Penangan Respons Streaming

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: "your-api-key-from-dashboard",
  baseURL: "http://localhost:20129/v1"
});

async function streamResponse(prompt) {
  const stream = await client.chat.completions.create({
    model: "cc/claude-sonnet-4-20250514",
    messages: [{ role: "user", content: prompt }],
    stream: true
  });

  for await (const chunk of stream) {
    const content = chunk.choices[0]?.delta?.content || "";
    process.stdout.write(content);
  }
}

streamResponse("Write a short story about AI");
```

### Perbandingan Multi-Model

```python
from openai import OpenAI

client = OpenAI(
    api_key="your-api-key-from-dashboard",
    base_url="http://localhost:20129/v1"
)

models = [
    "cc/claude-sonnet-4-20250514",
    "cx/deepseek-chat",
    "glm/glm-4-plus"
]

prompt = "Explain quantum computing in simple terms"

for model in models:
    response = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": prompt}]
    )
    print(f"\n=== {model} ===")
    print(response.choices[0].message.content)
```

## Pola Integrasi Umum

### Variabel Lingkungan

Simpan kredensial dengan aman:

```bash
# .env file
ROUTER_API_KEY=your-api-key-from-dashboard
ROUTER_BASE_URL=http://localhost:20129/v1
ROUTER_MODEL=cc/claude-sonnet-4-20250514
```

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.getenv("ROUTER_API_KEY"),
    base_url=os.getenv("ROUTER_BASE_URL")
)
```

### Penanganan Error

```python
from openai import OpenAI, OpenAIError

client = OpenAI(
    api_key="your-api-key",
    base_url="http://localhost:20129/v1"
)

try:
    response = client.chat.completions.create(
        model="cc/claude-sonnet-4-20250514",
        messages=[{"role": "user", "content": "Hello"}]
    )
    print(response.choices[0].message.content)
except OpenAIError as e:
    print(f"Error: {e}")
```

### Logika Retry

```python
import time
from openai import OpenAI, RateLimitError

client = OpenAI(
    api_key="your-api-key",
    base_url="http://localhost:20129/v1"
)

def chat_with_retry(prompt, max_retries=3):
    for attempt in range(max_retries):
        try:
            response = client.chat.completions.create(
                model="cc/claude-sonnet-4-20250514",
                messages=[{"role": "user", "content": prompt}]
            )
            return response.choices[0].message.content
        except RateLimitError:
            if attempt < max_retries - 1:
                time.sleep(2 ** attempt)  # Exponential backoff
            else:
                raise
```

## Pemecahan Masalah

### Masalah Koneksi

**Masalah:** Tidak dapat terhubung ke YurRouter
```bash
# Check if YurRouter is running
curl http://localhost:20129/health

# Expected response:
{"status": "ok"}
```

**Solusi:**
- Pastikan YurRouter berjalan
- Periksa port 20129 tidak diblokir
- Pastikan base URL benar (sertakan `/v1`)

### Error Autentikasi

**Masalah:** 401 Unauthorized
```
Error: Invalid API key
```

**Solusi:**
- Verifikasi API key dari dashboard
- Periksa format header Authorization: `Bearer your-api-key`
- Pastikan tidak ada spasi atau baris baru tambahan di API key

### Model Tidak Ditemukan

**Masalah:** 404 Model not found
```
Error: Model 'cc/claude-opus' not found
```

**Solusi:**
- Gunakan nama model yang persis (case-sensitive)
- Periksa model yang tersedia: `curl http://localhost:20129/v1/models`
- Pastikan model diaktifkan di plan Anda

### Masalah Timeout

**Masalah:** Request timeout
```
Error: Request timed out after 30s
```

**Solusi:**
- Tingkatkan timeout di konfigurasi klien
- Gunakan model yang lebih cepat untuk tugas yang sensitif terhadap waktu
- Periksa koneksi jaringan ke YurRouter

### Pembatasan Laju

**Masalah:** 429 Too Many Requests
```
Error: Rate limit exceeded
```

**Solusi:**
- Terapkan exponential backoff
- Kurangi frekuensi request
- Periksa batas laju di dashboard
- Pertimbangkan untuk meningkatkan plan

## Praktik Terbaik

### Keamanan
- Simpan API key di variabel lingkungan
- Jangan pernah commit API key ke version control
- Gunakan HTTPS untuk deployment cloud
- Rotasi API key secara berkala

### Performa
- Gunakan model yang sesuai dengan kompleksitas tugas
- Terapkan caching untuk query yang berulang
- Gunakan streaming untuk respons yang panjang
- Lakukan batch request jika memungkinkan

### Penanganan Error
- Selalu terapkan blok try-catch
- Tambahkan logika retry dengan exponential backoff
- Catat error untuk debugging
- Sediakan mekanisme fallback

### Optimasi Biaya
- Pilih model yang hemat biaya untuk tugas sederhana
- Simpan respons ke cache jika memungkinkan
- Pantau penggunaan di dashboard
- Atur batas request di kode

## Langkah Selanjutnya

- [Konfigurasi Cursor](cursor.md) untuk integrasi IDE
- [Siapkan Continue](continue.md) untuk VSCode
- [Jelajahi penggunaan CLI](../cli/basic-usage.md)
- [Pelajari pemilihan model](../models/overview.md)
- [Referensi API](../api/reference.md)
