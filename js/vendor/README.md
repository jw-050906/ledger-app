# 第三方程式庫

## anthropic-sdk-1.20.0.mjs

Anthropic 官方 TypeScript / JavaScript SDK（`@anthropic-ai/sdk`）1.20.0 版，打包成單一個瀏覽器用的 ES module。AI 辨識收據時用它呼叫 Claude API。

- 來源：`https://esm.sh/@anthropic-ai/sdk@1.20.0/es2022/sdk.bundle.mjs`
  （由 `https://esm.sh/@anthropic-ai/sdk@1.20.0?bundle&target=es2022` 指向）
- 下載日期：2026-12-12
- 檔案內容未經修改。檔尾的 `sourceMappingURL` 指向不存在的 `.map` 檔，開著開發者工具時 console 會出現一則 404 警告，屬正常現象，不影響使用。
- SHA-384：`sCl4LTjohCZIIL5dyT5rmDSYuyrKbKnMkcC+GxoXKbdqfOGI6W2YBiYAQevYQQFs`
  （計算方式：`openssl dgst -sha384 -binary anthropic-sdk-1.20.0.mjs | openssl base64 -A`）
- 授權：
  - `@anthropic-ai/sdk`：Apache License 2.0，全文見 `anthropic-sdk-LICENSE.txt`。上游沒有 NOTICE 檔。
  - 一併打包的 `@opentelemetry/api`（Apache-2.0）、`unenv`（MIT）、`buffer`（MIT）、`ieee754`（BSD-3-Clause）：全文見 `THIRD_PARTY_LICENSES.txt`。

### 為什麼放在專案裡，不直接從 esm.sh 載入

這段程式會拿到 API 金鑰，也能讀取手機上的帳務資料。放在專案裡有兩個好處：

1. 內容固定，任何變動都會出現在 git 紀錄。外部網站被入侵也不會影響 App。
2. 安全政策（index.html 的 CSP）不用再允許 esm.sh 整個網站。

### 如何升級

1. 下載新版本：`https://esm.sh/@anthropic-ai/sdk@<版本>?bundle&target=es2022`，打開後會看到實際檔案的路徑，再下載那個檔案。
2. 確認檔案不會再載入其他檔案（有的話，瀏覽器會被 CSP 擋下或抓不到，AI 辨識就會壞掉）：
   ```bash
   grep -noE "(\bimport\s*\(|\bimport\s*[\"']|\bfrom\s*[\"'])" 檔案
   grep -oE "https?://[^\"' )\`]+" 檔案 | sort -u
   ```
   第一個指令的結果應該只有 1 行 `import(`：那是錯誤訊息裡的文字 `import('node:buffer')`，不會真的執行。出現其他結果就表示新版會再載入別的檔案。第二個指令列出的網址中，實際會連線的應該只有 `https://api.anthropic.com`，其他都只是文件連結或作者網站。
3. 檔名改成新版本，並同步更新：
   - `js/ai-ocr.js` 的 import 路徑
   - `sw.js` 的快取清單，並把 `CACHE` 版本號加 1
   - 本說明的版本、下載日期、SHA-384
4. 看檔案結尾的「Bundled license information」與 esm.sh 打包了哪些套件（例如搜尋 `@opentelemetry`），同步更新 `THIRD_PARTY_LICENSES.txt`。
5. 對照 Anthropic 文件，確認 `js/ai-ocr.js` 使用的參數在新版仍然適用，並實際測試一次 AI 辨識。
6. 部署後在瀏覽器開發者工具的 Network 確認這個檔案的 Content-Type 是 JavaScript（例如 `text/javascript`）；主機不認得 `.mjs` 的話，把副檔名改成 `.js`。
