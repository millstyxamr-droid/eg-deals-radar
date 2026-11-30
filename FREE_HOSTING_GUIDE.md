# دليل تشغيل رادار الصفقات الفوري 24/7 مجاناً

تم بناء سكريبت `scripts/radar_daemon.js` ليشتغل **24 ساعة يومياً** بدل الـ Cron Job كل 15 دقيقة:
- يفحص صفحات العروض السريعة (`amazon-deals`, `jumia-flash-sales`, وأهم أقسام `bestsellers`) كل **2 إلى 4 دقائق عشوائياً**.
- أول ما يلاقي عرض حقيقي جديد (مثلاً الساعة `10:11`) **ينشره فوراً** في نفس الدقيقة.
- لو لقى أكتر من عرض في نفس الدورة، يوزعهم بفاصل عشوائي (**3–9 دقائق**) عشان النشر يبان طبيعي ومش روبوتي.
- يفتح Healthcheck HTTP على بورت `7860` (`/health`) عشان يشتغل على أي استضافة سحابية مجانية.

---

## الخيار 1 (الأقوى مجاناً للأبد): Oracle Cloud Always Free VPS
* **المواصفات المجانية للأبد:** 4 أنوية ARM + 24 جيجا رام (أو جهازين AMD 1GB RAM) — بدون نوم نهائياً.
* *ملاحظة:* يتطلب بطاقة بنكية للتحقق فقط (لا يخصم شيء في الباقة المجانية).

### خطوات التشغيل على Ubuntu:
```bash
# 1. تثبيت Node.js 22 و PM2
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
sudo npm install -g pm2

# 2. استنساخ المشروع وتثبيت المكتبات
git clone <YOUR_REPO_URL> amazon_eg_scraper
cd amazon_eg_scraper
npm ci
npx playwright install --with-deps chromium

# 3. إضافة مفاتيحك في .env
cp .env.example .env
nano .env   # ضع TELEGRAM_BOT_TOKEN و TELEGRAM_CHAT_ID و AMAZON_AFFILIATE_TAG

# 4. تشغيل الرادار والبوت 24/7
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

---

## الخيار 2 (مجاني بدون كارت بنكي): Hugging Face Spaces (Docker)
* **المواصفات المجانية:** 2 vCPU + 16 جيجا رام، يدعم Playwright و Docker بالكامل.
* **ملاحظة:** الـ Space المجاني ينام بعد 48 ساعة لو مفيش زيارات HTTP، فتقدر تخلي `cron-job.org` أو `UptimeRobot` (مجاني) يعمل Ping على رابط الـ Space `/health` كل 30 دقيقة عشان يفضل صاحي 24/7.

### خطوات التشغيل:
1. أنشئ حساب مجاني على [huggingface.co](https://huggingface.co) -> **New Space**.
2. اختر **Docker (Blank)** و **CPU Basic (Free - 16GB RAM)**.
3. ارفع ملفات المشروع (أو اربطه بـ GitHub)، وسيتم بناء الـ `Dockerfile` تلقائياً.
4. من **Settings -> Variables and secrets** أضف:
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
   - `AMAZON_AFFILIATE_TAG`
5. بمجرد ما يشتغل، اعمل Ping مجاني كل 30 دقيقة على `https://<your-space>.hf.space/health` من `UptimeRobot`.

---

## الخيار 3: اختبار سريع على جهازك
```bash
# تجربة دورة واحدة بدون إرسال فعلي للتليجرام
npm run radar:dry-run

# تشغيل الرادار الفوري فعلياً
npm run radar
```
