# Shift Builder (Head Office) — Static Web App

これは **GitHub Pages に置くだけで動く** ブラウザ完結のシフト作成アプリです（本部一括管理向け）。
ビルド不要、サーバ不要。CSVを読み込み、AM/PMのシフト自動割当（貪欲法）とKOT出力CSVを生成します。

## 使い方（超短縮）
1. このフォルダをそのまま GitHub リポジトリに入れる（例: `shift-builder`）。
2. GitHub の Settings → Pages → Branch: `main` / `/ (root)` → Save。
3. 公開URLにアクセスして、画面から `stores.csv` `employees.csv` `availability.csv` などを読み込む。
4. 期間と店舗を選んで **Generate Shifts** を押す → 未充足は赤表示。
5. **Export** から `generated_shifts.csv` と `kot_export.csv` をダウンロード。

## ファイル構成
- `index.html` … 画面/UI
- `styles.css` … 見た目
- `script.js` … ロジック（CSVパース、自動割当、出力）
- `samples/` … サンプルCSV一式

## 注意
- すべてブラウザ内で処理（LocalStorageに自動保存）。個人情報の扱いにご注意ください。
- 要件が増える場合は `script.js` のスコアリング関数を調整してください（TODOタグあり）。
