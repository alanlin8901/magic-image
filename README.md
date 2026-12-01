# MagicImage

在本機瀏覽器輸入提示詞，由你的 ComfyUI 伺服器生圖。網站只監聽本機的 `127.0.0.1`。

## 啟動

使用 Node.js 20 或以上版本。把以下網址換成你在這台電腦可連到的 ComfyUI 網址，在專案目錄執行。

```sh
COMFY_URL=http://192.168.1.10:8188 node server.mjs
```

開啟 <http://127.0.0.1:3000>，選擇 checkpoint、輸入提示詞，按「生成圖片」。結果會出現在右側，可以下載原圖。

若 ComfyUI 只能從遠端主機本機存取，可用 SSH 轉發。以下兩個指令分別在兩個終端執行，並把 `user@your-server` 換成你的 SSH 登入資訊。

```sh
ssh -N -L 8188:127.0.0.1:8188 user@your-server
```

```sh
node server.mjs
```

可用 `PORT=3001` 更改網站連接埠。內建工作流適用於可直接透過 CheckpointLoaderSimple 使用的 SD 1.5 或 SDXL 類模型。SD 1.5 可先選 512 × 512。

## 模型參數範本

選擇 checkpoint 後，會依檔名自動套用「參數範本」，也可以手動切換。每個 checkpoint 的調整會存在瀏覽器，下次選回來會沿用；按「恢復此模型預設」可回到範本值，「加入此模型的品質標籤」會把該模型的品質標籤加到前綴。

| 範本 | 自動對應 | 預設流程 |
| --- | --- | --- |
| Pony Diffusion V6 XL | 檔名含 pony 或 `v6.safetensors` | 832 × 1216、CLIP −2、25 步 Euler a Karras CFG 7 → Hires Fix 1.5×（15 步、去噪 0.45）→ 修臉（0.3）→ 修手（0.45）→ 自動去背 |
| Illustrious-XL v2.0 | 檔名含 illustrious | 832 × 1216、CLIP −2、28 步 Euler a CFG 6 → Hires Fix 1.5×（0.4）→ 修臉（0.35）→ 修手（0.4），去背預設關閉 |
| Juggernaut XL | 檔名含 juggernaut | 32 步 DPM++ 2M SDE Karras CFG 4.5，細修步驟預設關閉 |
| SDXL Base 1.0 | 檔名含 sd_xl_base | 1024 × 1024、30 步 Euler CFG 7 |
| 通用 | 其他 | 基本流程 |

Pony 範本對應 ComfyUI 中的「Pony V6 修正版 - 修臉修手」工作流。每個步驟（Hires Fix、修臉、修手、去背）都可以個別開關並調整步數、CFG、採樣器、排程器、去噪強度、偵測門檻、裁切倍率和附加提示詞。修臉／修手需要 ComfyUI-Impact-Pack、ComfyUI-Impact-Subpack 與 `models/ultralytics/bbox/` 中的偵測模型；去背需要 `models/background_removal/` 中的模型。缺少時該步驟會自動停用並顯示原因。

## 批量生成（資料夾匯入）

開啟 <http://127.0.0.1:3000/batch>，按「選擇資料夾」。資料夾裡的每個 `.json` 是一個人物或場景，每個子資料夾是一種類型，`_shared.json` 是所在資料夾的共用前綴，會套用到該資料夾和其子資料夾裡的每個項目。範例在 `examples/elf-kingdom/`：

```text
elf-kingdom/
  _shared.json            全部共用
  characters/_shared.json 人物立繪共用（直式、修臉修手、去背）
  characters/01-kael.json
  scenes/_shared.json     場景共用（橫式、不修臉、不去背）
  events/_shared.json     劇情 CG 共用（橫式、修臉修手）
```

項目檔（只有 `positive` 是必填）：

```json
{
  "name": "凱爾 Kael",
  "positive": "1boy, short messy black hair, blue eyes, traveler cloak",
  "negative": "1girl, female",
  "count": 2,
  "seed": 12345,
  "variants": [
    { "name": "立繪", "positive": "standing" },
    { "name": "戰鬥", "positive": "fighting stance, sword drawn" }
  ],
  "overrides": { "width": 1216, "height": 832 }
}
```

`variants` 的每個變化會各自生成，`count` 是每個變化的張數。一個檔案也可以放陣列，寫多個項目。

共用檔 `_shared.json`：

```json
{
  "label": "人物立繪",
  "positive": "solo, full body, white background",
  "negative": "multiple people, detailed background",
  "overrides": { "width": 832, "height": 1216, "background": { "enabled": true } }
}
```

最終提示詞依序合併：全域前綴（頁面上的模型品質標籤）→ 各層 `_shared.json` → 項目 → 變化，正面和負面分開合併。`overrides` 可覆寫 `width`、`height`、`batchSize`、`clip`、`base`、`hires`、`face`、`hand`、`background`，欄位名稱與頁面參數相同，例如 `"face": { "enabled": false, "denoise": 0.35 }`。較深層的設定優先。

讀取後可以用勾選框選擇要生成的類型和項目，展開項目可以檢查提示詞。任務會依序排入 ComfyUI 佇列，失敗的任務可以單獨重試，「停止並取消剩下的」會清掉尚未執行的任務。圖片存在 ComfyUI `output/MagicImage/<資料夾名稱-時間>/<類型>/<名稱>_00001_.png`。讀取的內容會暫存在瀏覽器，修改 JSON 後請重新選擇資料夾。

## 前綴、收藏與翻譯

正面和負面各有一個前綴欄位，送出時會與對應的正文合併。展開「提示詞收藏」可儲存和載入四個欄位。收藏存在目前瀏覽器，請使用同一個網址和連接埠開啟。

「立即翻成英文」會把翻譯填回欄位供你修改。「生成前自動中翻英」會在送出時翻譯，並保留畫面上的原文。翻譯使用本機的 Helsinki-NLP/opus-mt-zh-en，預設使用 `~/ComfyUI/venv/bin/python`，並將模型存到專案內的 `.cache/comfy-translation`。若專案內尚無快取，也會沿用相鄰 aetheria-rpg 專案的翻譯快取。

第一次使用或需要補齊模型檔時，請連網並在專案目錄執行以下指令。下載完成後即可離線翻譯。

```sh
"$HOME/ComfyUI/venv/bin/python" scripts/translate.py --setup
```

可用 `TRANSLATE_PYTHON` 指定伺服器使用的 Python。若使用 `TRANSLATE_HF_HOME` 或 `HF_HOME` 指定模型快取根目錄，下載模型和啟動伺服器時都要使用相同設定。

採樣器和排程器會讀取目前 ComfyUI 的 KSampler 選項。使用自訂工作流時，可加上 `NEGATIVE_INPUT=7.text` 啟用負面欄位，請把節點 ID 和欄位換成你的工作流所用的值。

## 照片合成

開啟 [照片合成](http://127.0.0.1:3000/compose)，選擇一張人物照片，輸入場景提示詞，再按「去背並生成照片」。例如「站在雨後的東京街頭，霓虹倒映在路面上，夜間街拍」。可以用中文或英文描述場景。

ComfyUI 先用 BiRefNet 去背，再讓 Qwen Image Edit 2511 以去背後的人物為參考生成新照片。頁面可預覽與下載合成照片和透明人物 PNG。模型會重新生成照片中的人物細節，五官、服裝或姿勢可能有變化。

連線的 ComfyUI 需要去背模型、Qwen Image Edit 2511、`qwen_2.5_vl_7b_fp8_scaled.safetensors` 文字編碼器和 `qwen_image_vae.safetensors`。GGUF Q4_K_M 透過 ComfyUI-GGUF 載入，並用 `ModelComputeDtype` 設定 BF16 運算。如果有 4 步 Lightning LoRA，會自動使用它。上傳檔案保存在 ComfyUI `input/MagicImage/compose`，成品存在 `output/MagicImage/compose`。

## 使用現有工作流

在 ComfyUI 匯出已可正常生圖的工作流，選擇「Export (API)」，並確認有 Save Image 或 Preview Image 輸出節點。從 JSON 找到提示詞節點的 ID 與字串輸入欄位，例如節點 `6` 的 `inputs.text`，再啟動：

```sh
COMFY_URL=http://192.168.1.10:8188 WORKFLOW_FILE=./workflow_api.json PROMPT_INPUT=6.text node server.mjs
```

自訂模式會使用匯出工作流中的模型、尺寸和 seed，並將網頁上輸入的提示詞填入指定欄位。使用 FLUX 或其他需要特定節點的模型時，可用這個模式沿用原本的流程。

[ComfyUI Server API 文件](https://docs.comfy.org/development/comfyui-server/comms_routes)
