import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.jsx';
import { LandingPage } from './pages/LandingPage.jsx';
import { RegisterItemPage } from './pages/RegisterItemPage.jsx';
import { ItemPage } from './pages/ItemPage.jsx';
import { MePage } from './pages/MePage.jsx';
import { WallPage } from './pages/WallPage.jsx';
import { AdminOverviewPage } from './pages/AdminOverviewPage.jsx';
import { AdminItemsPage } from './pages/AdminItemsPage.jsx';
import { AdminStickersPage } from './pages/AdminStickersPage.jsx';
import { AdminItemHistoryPage } from './pages/AdminItemHistoryPage.jsx';
import { AdminReviewPage } from './pages/AdminReviewPage.jsx';
import { LendLenderPage } from './pages/LendLenderPage.jsx';
import { LendReceiverPage } from './pages/LendReceiverPage.jsx';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/register" element={<RegisterItemPage />} />
          <Route path="/item/:id" element={<ItemPage />} />
          <Route path="/me" element={<MePage />} />
          <Route path="/wall" element={<WallPage />} />
          <Route path="/admin" element={<AdminOverviewPage />} />
          <Route path="/admin/items" element={<AdminItemsPage />} />
          <Route path="/admin/stickers" element={<AdminStickersPage />} />
          <Route path="/admin/item/:id" element={<AdminItemHistoryPage />} />
          <Route path="/admin/review" element={<AdminReviewPage />} />
          <Route path="/lend/lender" element={<LendLenderPage />} />
          <Route path="/lend/receiver" element={<LendReceiverPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
