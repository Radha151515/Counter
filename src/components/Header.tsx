import React from 'react';

export type AppView = 'COUNTER' | 'WA_SCANNER' | 'FARMER_PDF' | 'ID_CARD_STUDIO' | 'DESK_QR' | 'ADMIN';

interface HeaderProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  isAdminSignedIn: boolean;
  idCardMenuEnabled?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  activeView,
  onNavigate,
  isAdminSignedIn,
  idCardMenuEnabled = false,
}) => {
  return (
    <header className="no-print bg-white border-b border-slate-200 sticky top-0 z-30">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('COUNTER')}
          className="text-lg font-extrabold tracking-tight text-royalblue whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-royalblue"
        >
          AVIRAJ GYAN SETU
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => onNavigate('COUNTER')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
              activeView === 'COUNTER'
                ? 'border-saffron text-royalblue font-semibold'
                : 'border-transparent hover:text-royalblue'
            }`}
          >
            Print Counter
          </button>
          <button
            type="button"
            onClick={() => onNavigate('WA_SCANNER')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
              activeView === 'WA_SCANNER'
                ? 'border-saffron text-royalblue font-semibold'
                : 'border-transparent hover:text-royalblue'
            }`}
          >
            WhatsApp Scanner
          </button>
          <button
            type="button"
            onClick={() => onNavigate('FARMER_PDF')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
              activeView === 'FARMER_PDF'
                ? 'border-saffron text-royalblue font-semibold'
                : 'border-transparent hover:text-royalblue'
            }`}
          >
            Farmer ID PDF
          </button>
          {idCardMenuEnabled && (
            <button
              type="button"
              onClick={() => onNavigate('ID_CARD_STUDIO')}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                activeView === 'ID_CARD_STUDIO'
                  ? 'border-saffron text-royalblue font-semibold'
                  : 'border-transparent hover:text-royalblue'
              }`}
            >
              ID Card Maker
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('DESK_QR')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
              activeView === 'DESK_QR'
                ? 'border-saffron text-royalblue font-semibold'
                : 'border-transparent hover:text-royalblue'
            }`}
          >
            Counter QR
          </button>
          <button
            type="button"
            onClick={() => onNavigate('ADMIN')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
              activeView === 'ADMIN'
                ? 'border-saffron text-royalblue font-semibold'
                : 'border-transparent hover:text-royalblue'
            }`}
          >
            Admin Dashboard
          </button>
          <a
            href="https://wa.me/918875131557"
            target="_blank"
            rel="noreferrer"
            className="whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent hover:text-royalblue transition-colors"
          >
            WhatsApp 8875131557
          </a>
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => onNavigate(activeView === 'ADMIN' ? 'COUNTER' : 'ADMIN')}
            className="px-4 py-2 text-sm font-semibold text-white bg-royalblue hover:bg-royalblue-dark rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {activeView === 'ADMIN' ? 'Customer Counter' : isAdminSignedIn ? 'Open Admin' : 'Admin Login'}
          </button>
        </div>
      </div>

      {/* Compact mobile navigation row */}
      <div className="md:hidden border-t border-slate-100 px-4 py-2 flex items-center justify-between gap-4 text-xs font-medium text-slate-600 overflow-x-auto">
        <button
          type="button"
          onClick={() => onNavigate('COUNTER')}
          className={`whitespace-nowrap shrink-0 ${activeView === 'COUNTER' ? 'text-royalblue font-semibold' : ''}`}
        >
          Print Counter
        </button>
        <button
          type="button"
          onClick={() => onNavigate('WA_SCANNER')}
          className={`whitespace-nowrap shrink-0 ${activeView === 'WA_SCANNER' ? 'text-saffron font-semibold' : ''}`}
        >
          WA Scanner
        </button>
        <button
          type="button"
          onClick={() => onNavigate('FARMER_PDF')}
          className={`whitespace-nowrap shrink-0 ${activeView === 'FARMER_PDF' ? 'text-saffron font-semibold' : ''}`}
        >
          Farmer PDF
        </button>
        {idCardMenuEnabled && (
          <button
            type="button"
            onClick={() => onNavigate('ID_CARD_STUDIO')}
            className={`whitespace-nowrap shrink-0 ${activeView === 'ID_CARD_STUDIO' ? 'text-saffron font-semibold' : ''}`}
          >
            ID Cards
          </button>
        )}
        <button
          type="button"
          onClick={() => onNavigate('DESK_QR')}
          className={`whitespace-nowrap shrink-0 ${activeView === 'DESK_QR' ? 'text-royalblue font-semibold' : ''}`}
        >
          Counter QR
        </button>
        <button
          type="button"
          onClick={() => onNavigate('ADMIN')}
          className={`whitespace-nowrap shrink-0 ${activeView === 'ADMIN' ? 'text-royalblue font-semibold' : ''}`}
        >
          Admin Panel
        </button>
        <a
          href="https://wa.me/918875131557"
          target="_blank"
          rel="noreferrer"
          className="whitespace-nowrap shrink-0 text-saffron font-semibold"
        >
          WA: 8875131557
        </a>
      </div>
    </header>
  );
};
