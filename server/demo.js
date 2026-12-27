// Standalone local demonstration. These records never go to either platform.
export const demoUser = { username: 'Alex', password: 'relay-local-demo' }

export async function seed(accounts, queue) {
  const user = await accounts.create(demoUser.username, demoUser.password)
  const discord = await queue.connect({ platform: 'discord', target: 'community', token: 'mock' })
  const telegram = await queue.connect({ platform: 'telegram', target: 'Daily picks', token: 'mock' })
  const both = [discord, telegram]
  const samples = [
    ['Evan Brooks', 'evanbrooks', 3, 0, 'First light on the Matterhorn. Woke up at 4 AM and waited two hours for this exact moment. Worth every second.', both],
    ['Mia Chen', 'miachen', 4, null, 'Make the common things easy and the rare things possible. Still my favorite piece of design advice.', [discord]],
    ['Orbit', 'orbitdaily', 2, 2, 'Liftoff! A perfect night for a launch from the Space Coast. 🚀', [telegram]],
    ['Jack Meyer', 'jackmeyer', 6, 7, 'Somewhere on the edge of the Faroe Islands.', both],
    ['Daniel Park', 'danielpark', 5, null, 'Good tools give you more time to do the work you actually care about.', []],
    ['Forma Studio', 'formastudio', 1, 1, 'Concrete, glass, and an uninterrupted view of the Pacific.', []],
    ['Mia Chen', 'miachen', 4, 8, 'The last light of the day in Tokyo.', both],
  ]
  for (const [i, [authorName, handle, avatar, image, text, targets]] of samples.entries()) {
    const { post } = queue.add({ url: 'https://x.com/' + handle + '/status/' + (i+1), authorName, handle, text, targets }, user.id)
    queue.db.prepare('UPDATE posts SET avatarUrl=?,imageUrl=? WHERE id=?').run('sample:' + avatar, image == null ? '' : 'sample:' + image, post.id)
    if (i === samples.length - 1) {
      queue.db.prepare("UPDATE posts SET state='sent',scheduledAt=NULL,completedAt=? WHERE id=?").run(Date.now() - 3600000, post.id)
      queue.db.prepare(`UPDATE deliveries AS d SET status='sent',sentMessageId='simulated',sentAt=p.completedAt,
        sentLabel=b."group",sentTarget=b.target,sentAccountId=b.accountId
        FROM posts p, bots b WHERE d.postId=p.id AND d.botId=b.id AND p.id=?`).run(post.id)
    }
  }
  const first = Math.ceil((Date.now() + 12 * 60000) / 900000) * 900000
  queue.db.prepare("UPDATE posts SET scheduledAt=scheduledAt+?-(SELECT min(scheduledAt) FROM posts) WHERE state='queued'").run(first)
}
