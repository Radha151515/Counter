import { useEffect, useState } from 'react';
import { AppView, Header } from './components/Header';
import { CustomerCounterPage } from './pages/CustomerCounterPage';
import { CounterQrPosterPage } from './pages/CounterQrPosterPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { WhatsAppDocumentScanner } from './components/WhatsAppDocumentScanner';
import type { ActiveCustomerOrderSession } from './types';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('COUNTER');
  // Tokens kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string>('');
  const [customerSession, setCustomerSession] = useState<ActiveCustomerOrderSession | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('source') === 'counter-qr' || window.location.pathname === '/upload') {
      setActiveView('COUNTER');
      setCustomerSession(null);
    }
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        activeView={activeView}
        onNavigate={setActiveView}
        isAdminSignedIn={Boolean(adminToken)}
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
        {activeView === 'DESK_QR' && <CounterQrPosterPage />}
        {activeView === 'ADMIN' && (
          <AdminDashboardPage
            adminToken={adminToken}
            onAdminTokenChange={setAdminToken}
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
