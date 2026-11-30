/** Announcement footer action: active news discovery, numeric unread count and a read-only dialog. */
import { useState } from 'react'
import { useProductAnnouncementsFeed } from '../hooks/useProductAnnouncementsFeed'
import { useAnnouncementReadState } from '../hooks/useAnnouncementReadState'
import { countUnreadAnnouncements } from '../lib/announcementUnread'
import { buildApiUrlWithContext } from '../lib/apiUrl'
import { getBrowserEnv } from '../lib/browserEnv'
import { HOSTED_ANNOUNCEMENTS_FEED_URL } from '../lib/productAnnouncementsFeed'
import { FooterUnreadButton } from './FooterUnreadButton'
import { ProductAnnouncementsDialog } from './ProductAnnouncementsDialog'
import { useTr } from '../localization/i18n'

/** Counts only online-fetched or cached articles, never an invented or bundled announcement list. */
export function FooterAnnouncements({ deployment }: { deployment: 'cloud' | 'self-hosted' }) {
  const { tr } = useTr()
  const [open, setOpen] = useState(false)
  const feedUrl = deployment === 'cloud'
    ? buildApiUrlWithContext('/announcements.json', getBrowserEnv().apiBaseUrl, null)
    : HOSTED_ANNOUNCEMENTS_FEED_URL
  const query = useProductAnnouncementsFeed(feedUrl, true)
  const { readSlugs, markRead } = useAnnouncementReadState(feedUrl)
  const unreadCount = query.data ? countUnreadAnnouncements(query.data.catalog.announcements, readSlugs) : 0

  return (
    <>
      <FooterUnreadButton
        unreadCount={unreadCount}
        tooltip={unreadCount > 0 ? tr('announcements.unread', { count: unreadCount }) : tr('announcements.view')}
        ariaLabel={tr('announcements.view')}
        monospace
        onClick={() => setOpen(true)}
      >
        {tr('announcements.title')}
      </FooterUnreadButton>
      <ProductAnnouncementsDialog open={open} feedUrl={feedUrl} onClose={() => setOpen(false)} onRead={markRead} />
    </>
  )
}
