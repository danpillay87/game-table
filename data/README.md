# Word list

`enable1.txt` is the ENABLE word list (Enhanced North American Benchmark Lexicon), which is in the public domain. 172,823 words, lowercase a–z, one per line.

Source: https://github.com/dolph/dictionary/blob/master/enable1.txt (sha256 `3f16130220645692ed49c7134e24a18504c2ca55b3c012f7290e3e77c63b1a89`).

`scripts/build-wordlist.mjs` turns it into `worker/src/words.generated.js`. Along the way it removes swear words, slurs and sexual words (the safety blocklist in `shared/util.js` plus `data/excluded-words.txt`), because this is a children's game and anything on the board must be fine for a child to see. Removed words simply count as "not in the word list".
