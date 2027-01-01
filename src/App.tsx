import { useEffect } from 'react';
import {
  CalendarCheck,
  ClipboardList,
  MessageCircle,
  Pill,
  QrCode,
  ReceiptText,
  User,
} from 'lucide-react';
import { readAloud } from './lib/tts';
import { HealthProvider, useHealth } from './context/HealthContext';
import { TodayView } from './views/TodayView';
import { MedicinesView } from './views/MedicinesView';
import { ReportsView } from './views/ReportsView';
import { BillingView } from './views/BillingView';
import { AskView } from './views/AskView';
import { ProfileView } from './views/ProfileView';
import { SmartUploadModal } from './components/SmartUploadModal';
import { QrHubModal } from './components/QrHubModal';
import { SharedCardPage } from './components/SharedCardPage';
import { PhoneUploadPage } from './components/PhoneUploadPage';
import { t } from './lib/copy';
import type { NavTab } from './lib/types';

const NAV_ITEMS: Array<{ id: NavTab; labelKey: 'navToday' | 'navMedicines' | 'navReports' | 'navBilling' | 'navAsk' | 'navProfile'; icon: typeof CalendarCheck }> = [
  { id: 'today', labelKey: 'navToday', icon: CalendarCheck },
  { id: 'medicines', labelKey: 'navMedicines', icon: Pill },
  { id: 'reports', labelKey: 'navReports', icon: ClipboardList },
  { id: 'billing', labelKey: 'navBilling', icon: ReceiptText },
  { id: 'ask', labelKey: 'navAsk', icon: MessageCircle },
  { id: 'profile', labelKey: 'navProfile', icon: User },
];

function BrandGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="6.5" y="2" width="3" height="12" rx="1.5" fill="#1d1d1f" />
      <rect x="2" y="6.5" width="12" height="3" rx="1.5" fill="#1d1d1f" />
    </svg>
  );
}

function AppShell() {
  const {
    activeTab,
    setActiveTab,
    language,
    setLanguage,
    openUploadModal,
    qrModalOpen,
    qrInitialTab,
    openQrModal,
    closeQrModal,
    toastMessage,
  } = useHealth();

  useEffect(() => {
    const onFirstGesture = () => {
      readAloud.unlock();
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-white text-[#1d1d1f]">
      {/* Calm 44px Apple-Style Global Navigation Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-[#e6e6e8] bg-[#fafafc]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-11 max-w-[1024px] items-center justify-between gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setActiveTab('today')}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f]"
          >
            <BrandGlyph />
            <span>{t('brand', language)}</span>
          </button>

          <nav className="hidden items-center gap-6 md:flex" aria-label="Primary navigation">
            {NAV_ITEMS.map(({ id, labelKey }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  aria-current={active ? 'page' : undefined}
                  className={`shrink-0 whitespace-nowrap text-[12px] leading-none tracking-[-0.12px] transition-colors ${
                    active ? 'font-medium text-[#1d1d1f]' : 'font-normal text-[#1d1d1f]/70 hover:text-[#1d1d1f]'
                  }`}
                >
                  {t(labelKey, language)}
                </button>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setLanguage(language === 'en' ? 'ne' : 'en')}
              className="shrink-0 whitespace-nowrap rounded-full border border-[#d6d6d6] bg-transparent px-2.5 py-1 text-[11px] font-medium leading-none text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
            >
              {language === 'en' ? 'नेपाली' : 'EN'}
            </button>

            <button
              type="button"
              onClick={() => openQrModal('whatsapp')}
              aria-label="Connect WhatsApp & QR"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#d6d6d6] bg-transparent px-2.5 py-1 text-[12px] leading-none tracking-[-0.12px] text-[#1d1d1f] transition-colors hover:border-[#1d1d1f] sm:px-3"
            >
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Connect</span>
            </button>

            <button
              type="button"
              onClick={() => openUploadModal('upload')}
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-[#0071e3] px-3.5 py-1.5 text-[12px] font-medium leading-none tracking-[-0.12px] text-white transition-colors hover:bg-[#0066cc]"
            >
              {t('uploadCta', language)}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 pb-20 md:pb-0">
        <div key={activeTab} className="view-enter">
          {activeTab === 'today' && <TodayView />}
          {activeTab === 'medicines' && <MedicinesView />}
          {activeTab === 'reports' && <ReportsView />}
          {activeTab === 'billing' && <BillingView />}
          {activeTab === 'ask' && <AskView />}
          {activeTab === 'profile' && <ProfileView />}
        </div>
      </main>

      {activeTab !== 'ask' && (
        <footer className="no-print hidden border-t border-[#d6d6d6] bg-[#f5f5f7] md:block">
          <div className="mx-auto flex max-w-[1024px] items-center justify-between px-6 py-5 text-[12px] tracking-[-0.12px] text-[#707070]">
            <span className="font-medium text-[#1d1d1f]">SwasthyaSathi</span>
            <span>{t('disclaimer', language)}</span>
          </div>
        </footer>
      )}

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="no-print fixed bottom-0 left-0 right-0 z-30 border-t border-[#e6e6e8] bg-[#fafafc]/90 backdrop-blur-xl md:hidden"
      >
        <div className="grid h-[58px] grid-cols-6 items-center">
          {NAV_ITEMS.map(({ id, labelKey, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] tracking-[-0.1px] transition-colors ${
                  active ? 'font-medium text-[#0071e3]' : 'font-normal text-[#707070]'
                }`}
              >
                <Icon className="h-[19px] w-[19px]" aria-hidden="true" />
                <span>{t(labelKey, language)}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <SmartUploadModal />
      <QrHubModal open={qrModalOpen} initialTab={qrInitialTab} onClose={closeQrModal} />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="panel-enter pointer-events-none fixed right-4 top-14 z-50 rounded-full bg-[#1d1d1f] px-4 py-2 text-[12px] font-medium tracking-[-0.12px] text-white sm:right-6"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const cardToken = params?.get('card');
  const uploadSession = params?.get('upload');

  if (cardToken && /^[A-Za-z0-9_-]{6,64}$/.test(cardToken)) {
    return <SharedCardPage token={cardToken} />;
  }
  if (uploadSession && /^[A-Za-z0-9_-]{6,64}$/.test(uploadSession)) {
    return <PhoneUploadPage sessionId={uploadSession} />;
  }

  return (
    <HealthProvider>
      <AppShell />
    </HealthProvider>
  );
}
