import { Portal } from '@mui/base/Portal'
import { Box } from '@mui/joy'
import React from 'react'
import { useEffect, useState } from 'react'
import { appShellDesktopSecondaryNavHostId } from '../AppShell.constants'
import { smoothScrollToElement } from '../../lib/smoothScroll'
import { tr } from '../../localization/i18n'

function scrollToSection(id: string) {
  const target = document.getElementById(id)
  if (target) smoothScrollToElement(target)
}

export type SectionNavEntry = {
  id: string
  label: string
  desktopLabel?: string
  ariaLabel?: string
  count?: number
}

const sectionNavPalette = {
  border: 'var(--printstream-section-nav-border)',
  background: 'var(--printstream-section-nav-background)',
  shadowRing: 'var(--printstream-section-nav-shadow-ring)',
  text: 'var(--printstream-section-nav-text)',
  textHover: 'var(--printstream-section-nav-text-hover)',
  focusRing: 'var(--printstream-section-nav-focus-ring)',
  count: 'var(--printstream-section-nav-count)',
  separator: 'var(--printstream-section-nav-separator)'
} as const

export function SectionNav({
  sections,
  mb = 3,
  'aria-label': ariaLabel
}: {
  sections: SectionNavEntry[]
  mb?: number
  'aria-label'?: string
}) {
  const [desktopHost, setDesktopHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setDesktopHost(document.getElementById(appShellDesktopSecondaryNavHostId))
  }, [])

  const desktopNav = (
    <Box
      component="nav"
      aria-label={ariaLabel ?? tr('common.page-sections')}
      sx={{
        display: { xs: 'none', sm: 'flex' },
        mb,
        justifyContent: 'center'
      }}
    >
      <Box
        sx={{
          display: 'inline-flex',
          width: 'fit-content',
          maxWidth: 'calc(100% - 8px)',
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'nowrap',
          justifyContent: 'center',
          overflowX: 'auto',
          overflowY: 'hidden',
          scrollbarWidth: 'none',
          '&::-webkit-scrollbar': {
            display: 'none'
          },
          gap: 0,
          px: 2.5,
          py: 1,
          borderTop: 'none',
          borderLeft: `1px solid ${sectionNavPalette.border}`,
          borderRight: `1px solid ${sectionNavPalette.border}`,
          borderBottom: `1px solid ${sectionNavPalette.border}`,
          borderTopLeftRadius: 0,
          borderTopRightRadius: 0,
          borderBottomLeftRadius: 'var(--joy-radius-xl, 16px)',
          borderBottomRightRadius: 'var(--joy-radius-xl, 16px)',
          backgroundColor: sectionNavPalette.background,
          backdropFilter: 'blur(12px) saturate(1.06)',
          WebkitBackdropFilter: 'blur(12px) saturate(1.06)',
          boxShadow: [
            '0 14px 26px -18px rgba(0, 0, 0, 0.72)',
            'inset 0 -1px 0 rgba(255, 255, 255, 0.05)',
            `0 0 0 1px ${sectionNavPalette.shadowRing}`
          ].join(', ')
        }}
      >
        {sections.map(({ id, label, desktopLabel, ariaLabel, count }, i) => (
          <Box key={id} sx={{ display: 'flex', alignItems: 'center' }}>
            {i > 0 && (
              <Box
                component="span"
                aria-hidden
                sx={{ mx: 1.5, color: sectionNavPalette.separator, userSelect: 'none', fontSize: 'sm' }}
              >
                ·
              </Box>
            )}
            <Box
              component="button"
              aria-label={ariaLabel ?? label}
              onClick={() => scrollToSection(id)}
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.75,
                border: 'none',
                background: 'none',
                padding: 0,
                color: sectionNavPalette.text,
                fontSize: 'var(--joy-fontSize-md)',
                fontWeight: 'var(--joy-fontWeight-md)',
                fontFamily: 'var(--joy-fontFamily-body)',
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                transition: 'color 150ms ease',
                '&:hover': { color: sectionNavPalette.textHover },
                '&:focus-visible': {
                  outline: `2px solid ${sectionNavPalette.focusRing}`,
                  outlineOffset: 3,
                  borderRadius: 2
                }
              }}
            >
              <Box component="span">{desktopLabel ?? label}</Box>
              {count != null && count > 0 && (
                <Box
                  component="span"
                  sx={{
                    color: sectionNavPalette.count,
                    fontSize: 'var(--joy-fontSize-sm)',
                    fontWeight: 'var(--joy-fontWeight-md)'
                  }}
                >
                    {count}
                </Box>
              )}
            </Box>
          </Box>
        ))}
      </Box>
    </Box>
  )

  return desktopHost ? <Portal container={desktopHost}>{desktopNav}</Portal> : null
}
