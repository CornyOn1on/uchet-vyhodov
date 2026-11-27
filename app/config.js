// config.js — настройки подключения к облаку Supabase.
// Заполнено для проекта uchet-vyhodov. Ключ anon безопасен для браузера (RLS включён).
window.APP_CONFIG = {
  SUPABASE_URL: "https://dsgqzgwdzpnurdpclxuo.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRzZ3F6Z3dkenBudXJkcGNseHVvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU3Nzc1MTcsImV4cCI6MjExMTM1MzUxN30.wLUPJGP132Sncj8kqoMIw-QBYi0C01b2De2KZkAaZ3Y",
  // Если логин введён без "@", дописываем этот домен (вход как "admin", без email)
  EMAIL_DOMAIN: "@uchet.local",
};
