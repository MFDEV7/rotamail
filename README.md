# RotaMail — Güvenli, Render + Turso Destekli Mobil & Masaüstü PWA E-posta Otomasyonu

Kendi hesabınla **JWT korumalı**, telefonuna ve bilgisayarına uygulama (PWA) olarak kurulabilen, **Turso bulut SQLite** + **uygulama içi ayarlanabilir Keep-Alive ping** motoruna sahip B2B e-posta otomasyon sistemi.

## Render + Turso Ücretsiz 7/24 Kurulum (3 Adım — Kart Gerektirmez)

1. **Ücretsiz Turso Bulut Veritabanı Aç (`turso.tech`):**
   - Ücretsiz hesap aç ve `rotamail` adında bir veritabanı oluştur.
   - Veritabanı adresini (`TURSO_DATABASE_URL` — `libsql://...`) ve erişim anahtarını (`TURSO_AUTH_TOKEN`) kopyala.
2. **GitHub'a Yükle ve Render'da Yayınla (`render.com`):**
   - Bu klasörü kendi özel (Private) GitHub depona gönder.
   - Render'da **New → Blueprint** seçip deponu bağla (`render.yaml` tüm güvenlik anahtarlarını otomatik üretir).
   - Sadece `TURSO_DATABASE_URL` ve `TURSO_AUTH_TOKEN` değerlerini yapıştırıp **Apply** de.
3. **Keep-Alive Ping ve Yedek Uyanma:**
   - Render'ın verdiği `https://uygulaman.onrender.com` adresini açıp ilk yönetici hesabını oluştur.
   - **Ayarlar → Sunucu & Ping** sekmesinden otomatik ping süresini (ör. `8`, `10` veya `12` dakika) istediğin gibi değiştirip kaydet — anında devreye girer!
   - *(Ek güvence)* Render bakım nedeniyle yeniden başlatırsa diye aynı sekmedeki kopyalanabilir ping adresini ücretsiz `cron-job.org`'a veya GitHub Repo Secrets'a (`ROTAMAIL_URL` + `CRON_SECRET`) eklersen `.github/workflows/keep-alive.yml` de otomatik yedek uyanma sağlar.

## Yerel Bilgisayarda Başlatma
Windows'ta [BASLAT.bat](./BASLAT.bat) dosyasına çift tıkla veya:
```bash
npm run build
npm start
```
Tarayıcıda aç: `http://localhost:3847` (Yerelde `TURSO_DATABASE_URL` yoksa otomatik olarak `data/rotamail.db` yerel SQLite dosyasını kullanır.)
