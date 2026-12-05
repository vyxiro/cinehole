import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import { Sidebar } from './components/Sidebar';
import { ToastOverlay } from './components/ToastOverlay';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { ExplorePage } from './pages/ExplorePage';
import { LibraryPage } from './pages/LibraryPage';
import { DetailsPage } from './pages/DetailsPage';
import { PlayerPage } from './pages/PlayerPage';

function AppRoutes() {
  const { state, loading } = useApp();
  const defaultLanding = state?.settings.defaultHomeScreen || '/home';

  if (loading && !state) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <img src="/logo.png" alt="CineHole" width={88} height={88} style={{ marginBottom: 12, objectFit: 'contain' }} />
          <div style={{ fontWeight: 700, fontSize: 18 }}>Loading CineHole...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar />
      <main className="main-viewport">
        <Routes>
          <Route path="/" element={<Navigate to={defaultLanding} replace />} />
          <Route path="/home" element={<HomePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/details/:id" element={<DetailsPage />} />
          <Route path="/watch" element={<PlayerPage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      </main>
      <ToastOverlay />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppRoutes />
      </AppProvider>
    </BrowserRouter>
  );
}
