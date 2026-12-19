# نشر BYTE Python Playground على Cloudflare Pages

## قبل البدء

- أنشئ مستودع GitHub جديداً باسم `byte-python-playground`.
- الأفضل أن ترفع **محتويات** هذا المجلد إلى جذر المستودع؛ يجب أن يظهر `package.json` و`index.html` مباشرة في الجذر.
- إذا رفعت المجلد `byte-python-playground` نفسه إلى المستودع بدلاً من محتوياته، اضبط **Root directory** على `byte-python-playground`.
- لا ترفع أي ملفات Moodle backup أو كلمات مرور أو مفاتيح خاصة.

## إنشاء مشروع Cloudflare Pages

1. افتح https://dash.cloudflare.com/ وسجّل الدخول.
2. افتح **Workers & Pages**.
3. اختر **Create application** ثم **Pages** أو **Continue to Pages**.
4. اختر **Import an existing Git repository**.
5. اربط GitHub وامنح Cloudflare صلاحية الوصول إلى مستودع `byte-python-playground` فقط.
6. اختر المستودع ثم **Begin setup**.
7. أدخل الإعدادات التالية:

   - Project name: `byte-python-playground` (أو اسم متاح تختاره)
   - Production branch: `main`
   - Framework preset: `Vite`
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Root directory: اتركه فارغاً إذا كان `package.json` في جذر المستودع؛ وإلا اختر المجلد الذي يحتوي `package.json` (مثلاً `byte-python-playground`)
   - Environment variable: `NODE_VERSION` = `22.16.0`

8. اضغط **Save and Deploy**.
9. بعد نجاح النشر افتح رابط `*.pages.dev` الذي يعرضه Cloudflare.

## اختبار شرط العزل الأمني

افتح رابط Pages في تبويب مستقل، وليس داخل إطار مضمن في Moodle. افتح أدوات المطور (F12) ثم Console ونفّذ:

```js
crossOriginIsolated
```

يجب أن تكون النتيجة `true`. يتضمن ناتج البناء `dist/_headers` تلقائياً من `public/_headers`؛ يضيف الملف COOP وCOEP المطلوبين لدعم `SharedArrayBuffer` الذي يستخدمه المحرر للإدخال التفاعلي والإيقاف.

إذا كانت النتيجة `false` فلا تربط المحرر بالطلاب بعد؛ افتح تبويب **Network** وتأكد أن استجابة الصفحة تتضمن:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

## ربطه بـ Moodle / Gnomio

1. افتح دورة Python في `bytely.gnomio.com` بحساب المدير.
2. فعّل التحرير.
3. أضف نشاطاً أو مورداً ثم **URL**.
4. الاسم: `مساحتي البرمجية – Python`.
5. الرابط: عنوان Pages الذي نشرته.
6. في إعدادات العرض اختر **Open in new window** أو افتحه في نافذة جديدة. هذا مهم لأن `SharedArrayBuffer` والعزل عبر المصادر قد لا يعملان داخل iframe تابع لنطاق Moodle.
7. احفظ وجربه من حساب طالب.

## ملاحظات التشغيل

- في أول زيارة قد يستغرق تحميل Python عدة ثوانٍ؛ بعد ذلك يستفيد المتصفح من التخزين المؤقت.
- المحرر يدعم التدريب، `print()` و`input()` والأخطاء والتنزيل كملف `.py`.
- الكود يُنفّذ على جهاز الطالب داخل المتصفح، وليس على خادم BYTE. لذلك لا تستخدم نتائجه لتقييم رسمي أو درجات موثوقة.
- Pyodide لا يطابق تثبيت CPython الكامل؛ بعض الحزم والميزات التي تحتاج نظام تشغيل أصلياً أو مآخذ شبكة أو تعدد خيوط قد لا تعمل.
- لا تضع أسراراً أو كلمات مرور في المستودع.
