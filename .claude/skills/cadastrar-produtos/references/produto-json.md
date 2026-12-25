# Formato do produto.json

One file inside each product folder. It links every photo to its modelo name and price, and holds the texts. `validate` checks it and adds `stamp`; never write `stamp` by hand.

```json
{
  "name": "Chaveiro Exemplo",
  "description": "350 to 450 characters",
  "category": "key-chains",
  "franchise": "",
  "sizes": [],
  "bestseller": false,
  "covers": ["cover01.png", "cover02.png"],
  "video": null,
  "modelos": [
    { "file": "Pizza-79.90.png", "name": "Pizza", "price": 79.9 },
    { "file": "geminiImage-59,90.png", "name": "Selfie", "price": 59.9 },
    {
      "file": "t-shirt-89,90.jpeg",
      "name": "Preto",
      "price": 89.9,
      "reason": "o arquivo só repete o tipo do produto"
    }
  ],
  "characteristics": [
    { "title": "Título Curto", "description": "40 to 65 characters" }
  ],
  "benefits": ["50 to 60 characters"],
  "questions": [],
  "notes": [],
  "answers": {}
}
```

| Field                           | What to write                                                                                                                                                                                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `covers`, `bestseller`, `video` | Copy what `prepare` printed. `covers` can be `[]`                                                                                                                                                                                                              |
| `category`                      | Exactly as in the list. If nothing fits, use `""` and ask, suggesting a name for the user to create. The user already chose `camiseta` for t-shirts and `acessorio-celular` for phone holders; for others, suggest the same style (short, lower case, hyphens) |
| `franchise`                     | Exactly as in the list, by who owns the character: Batman is DC (`dc` or `DC`, whichever the list has), Homem-Aranha is `Marvel`. `""` when none is visible. If you see one that is not in the list, use `""` and ask                                          |
| `sizes`                         | Clothing: `["S","M","L","XL","XXL"]`, or the ones from info.txt. Anything else: `[]`                                                                                                                                                                           |
| `modelos`                       | One row per photo that is not a cover, with the `file` and `price` that `prepare` printed. A photo without a price gets `null`                                                                                                                                 |
| `characteristics`, `benefits`   | Exactly 4 of each                                                                                                                                                                                                                                              |
| `questions`                     | What only the user can answer. Any item here stops this product. Do not repeat the PERGUNTAR lines from `prepare`; the script adds them                                                                                                                        |
| `notes`                         | Worth knowing, but does not stop the product                                                                                                                                                                                                                   |
| `answers`                       | Always `{}` when you create the file. Only the main conversation fills it, with what the user really answered                                                                                                                                                  |

## Modelo names

Look at all modelo photos together before naming any.

1. **The file has a real name** (`Pizza`): use it exactly.
2. **The name is generic** (`prepare` says "nome genérico"), or it only repeats the product type (`t-shirt`): name it from the photo. For the second case, add `reason`.
   - Same pose, only the color changes: the color, such as `Preto`
   - Different pose, scene or character: a short name for it, such as `Selfie`, `Luta` or the character's name
   - Both change: pose, then color, such as `Luta Preto`
3. Use 1 to 3 words in Brazilian Portuguese, unique within the product.

`prepare` already prints the first letter as a capital (`rick` becomes `Rick`).

Keep the file's name and add a question when the photo shows something else, when the name looks misspelled (the box says "Negan", the file says "negon"), or when two photos would get the same name. In the question, say what you see and suggest a name, so the user can answer with one word.

## Answers

| User's answer                | Where it goes                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------------- |
| Price of a photo without one | `"answers": { "prices": { "Pizza.png": 59.9 } }`, and the same number in that modelo               |
| Which covers, in order       | `"answers": { "covers": ["cover02.png", "cover01.png"] }`, and the same list in `covers`           |
| Where the video goes         | `"answers": { "videoPlacement": "gallery" }` or `"description"`, and the same in `video.placement` |
| Franchise                    | `"answers": { "franchise": "Marvel" }`, or `""` for none, and the same in `franchise`              |
| Only some sizes              | `"answers": { "sizes": ["S", "M"] }`, and the same in `sizes`                                      |
| "Pode dizer que é oficial"   | `"answers": { "claims": ["oficial"] }`                                                             |
| Name of a modelo             | the new `name`, with `"reason": "confirmado por você"`                                             |

After an answer, remove its question. A wrong price in a file name is fixed by renaming the file, which the user does.
