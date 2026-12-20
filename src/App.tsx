import { useEffect, useState } from 'react';
import { AppView, Header } from './components/Header';
import { CustomerCounterPage } from './pages/CustomerCounterPage';
import { CounterQrPosterPage } from './pages/CounterQrPosterPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { WhatsAppDocumentScanner } from './components/WhatsAppDocumentScanner';
import { UniversalIdCardStudio } from './components/UniversalIdCardStudio';
import { FarmerIdPdfExtractor } from './components/FarmerIdPdfExtractor';
import type { ActiveCustomerOrderSession } from './types';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('COUNTER');
  // Tokens kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string>('');
  const [customerSession, setCustomerSession] = useState<ActiveCustomerOrderSession | null>(null);
  const [idCardMenuEnabled, setIdCardMenuEnabled] = useState<boolean>(false);

  const refreshPublicFeatureFlags = () => {
    fetch('/api/counter/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.id_card_customer_enabled === 'boolean') {
          setIdCardMenuEnabled(data.id_card_customer_enabled);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('source') === 'counter-qr' || window.location.pathname === '/upload') {
      setActiveView('COUNTER');
      setCustomerSession(null);
    }
    refreshPublicFeatureFlags();
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        activeView={activeView}
        onNavigate={setActiveView}
        isAdminSignedIn={Boolean(adminToken)}
        idCardMenuEnabled={idCardMenuEnabled}
      />

      <div className="flex-1">
        {activeView === 'COUNTER' && (
          <CustomerCounterPage
            activeSession={customerSession}
            onSessionChange={setCustomerSession}
          />
        )}
        {activeView === 'WA_SCANNER' && (
          <WhatsAppDocumentScanner
            isAdmin={false}
            onOrderCreated={(session) => {
              setCustomerSession(session);
              setActiveView('COUNTER');
            }}
          />
        )}
        {activeView === 'FARMER_PDF' && (
          <FarmerIdPdfExtractor
            isAdmin={false}
            onOrderCreated={(session) => {
              setCustomerSession(session);
              setActiveView('COUNTER');
            }}
          />
        )}
        {activeView === 'ID_CARD_STUDIO' && (
          idCardMenuEnabled ? (
            <UniversalIdCardStudio
              isAdmin={false}
              onOrderCreated={(session) => {
                setCustomerSession(session);
                setActiveView('COUNTER');
              }}
            />
          ) : (
            <div className="max-w-lg mx-auto px-4 py-16 text-center space-y-3">
              <h2 className="text-lg font-bold text-royalblue">Admin Authorization Required</h2>
              <p className="text-sm text-slate-600">
                The Universal ID Card Maker is currently enabled for Admin use only. Please contact the AVIRAJ Counter operator.
              </p>
              <button
                type="button"
                onClick={() => setActiveView('COUNTER')}
                className="px-4 py-2 bg-royalblue text-white text-sm font-semibold rounded-lg cursor-pointer"
              >
                Back to Print Counter
              </button>
            </div>
          )
        )}
        {activeView === 'DESK_QR' && <CounterQrPosterPage />}
        {activeView === 'ADMIN' && (
          <AdminDashboardPage
            adminToken={adminToken}
            onAdminTokenChange={setAdminToken}
            onIdCardMenuChanged={setIdCardMenuEnabled}
          />
        )}
      </div>

      <footer className="no-print border-t border-slate-200 bg-white py-5 px-4 text-center text-xs text-slate-500">
        <p className="font-semibold text-royalblue">
          AVIRAJ GYAN SETU · <span className="text-saffron">ज्ञान • सेवा • सफलता | One Stop Solution</span>
        </p>
        <p className="mt-1">
          Website:{' '}
          <a
            href="https://avirajgyansetu.com"
            target="_blank"
            rel="noreferrer"
            className="text-royalblue hover:underline"
          >
            https://avirajgyansetu.com
          </a>{' '}
          · WhatsApp: 8875131557
        </p>
      </footer>
    </div>
  );
}
