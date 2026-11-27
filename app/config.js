// config.js — настройки подключения к облаку Supabase.
//
// Вставьте сюда два значения из Supabase → Project Settings → API:
//   1. SUPABASE_URL      — Project URL, например "https://abcdefgh.supabase.co"
//   2. SUPABASE_ANON_KEY — anon public key (длинная строка, начинается на "eyJ...")
//
// Если оставить пустыми — приложение работает в локальном режиме (данные в телефоне),
// как раньше. Как только вставите ключи — включится облачный режим с входом по email.

window.APP_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
};
