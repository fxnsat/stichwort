#!/bin/sh
# Hängt an mehr.js einen Prüfsummen-Anhang, damit Handys nach einer Änderung die neue Datei laden.
H=$(shasum mehr.js | cut -c1-8)
sed -i '' "s|<script src=\"mehr.js[^\"]*\"></script>|<script src=\"mehr.js?v=$H\"></script>|" index.html
