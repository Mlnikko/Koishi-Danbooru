// Compiled against both the checkout and the installed tarball. Never executed.
import type { Context } from 'koishi'
import { DanbooruError, type Page, type Rating } from 'koishi-plugin-danbooru'

declare const ctx: Context
ctx.inject(['danbooru'], async ({ danbooru }) => {
  try {
    danbooru.isAllowed({ id: 42, rating: 'g', tag_string: null, file_url: null, large_file_url: null })
    const [raw] = await danbooru.popular()
    // @ts-expect-error An upstream file URL can be explicitly null.
    raw.file_url satisfies string | undefined
    const result = await danbooru.posts.search({ tags: ['scenery'], page: 2, limit: 8 })
    result satisfies Page<{ id: number, rating: Rating, tag_string: string, artist: string, rank: number }>
    if (result.items.length) {
      const media = await danbooru.media.get(result.items[0].id)
      media.bytes satisfies Buffer
    }
    const reply = await danbooru.browse('post 42')
    if (typeof reply !== 'string') reply.bytes satisfies Buffer
  } catch (error) {
    if (error instanceof DanbooruError && error.code === 'RATE_LIMITED') return
    throw error
  }
})
