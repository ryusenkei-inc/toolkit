# CLAUDE.md

複数のリポで共有するパッケージのモノリポ。構成と運用は[README.md](README.md)にある。

## 方針

- エントリポイントはパッケージごとの`src/index.ts`。exportするのは外部で使うものだけで、他パッケージのものをexportし直さない
- パッケージはnpmにpublicで公開する。パッケージに入るのは`package.json`の`files`だけ（ビルドするパッケージは`dist`）
- 秘密値、個人名、特定のリポに固有の値をリポに書かない。個人名はコード、コメント、ドキュメント、設定値、`package.json`の`author`のすべてが対象
- YAMLの拡張子は`.yaml`にする（pnpmのファイルに合わせる）
- バージョンはsemverで上げる。利用する側は`^`で依存するので、破壊的変更では0.xの間はminor、1.0.0以降はmajorを上げる
- 変更はパッケージの`CHANGELOG.md`（Terraformは`terraform/CHANGELOG.md`）に、機能のPRで書く。破壊的変更には、利用する側が切り替えに使う旧 → 新の対応表を載せる

## 書き方

- ソフトウェアの用語で書く。比喩、経緯、人名は書かない
- 和文と英数字の間にスペースを入れない。日本語の文は句点で終える（見出し、表のセル、コミットのsubjectは付けない）
- 文書は常体。短い文にし、列挙は箇条書きにする
- コメントは最小限。意図は名前で表す
- READMEは英語で書く（公開のパッケージのため）。パッケージのREADMEは使う人向け、リポのREADMEは開発と公開の手順

## Git

- コミットはConventional Commitsのタイトル1行。typeとscopeは英語、subjectは日本語。本文とトレーラーは付けない
- バージョンを上げるだけのコミットは`chore(release): <package>@<version>`
- 変更したファイルを指定してaddする（一括のaddをしない）
- force pushしない
