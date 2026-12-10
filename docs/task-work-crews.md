# فرق العمل والعمال المنفّذون من CMMS

## التنفيذ

- مصدر الفرق: فرق الصيانة `maintenance_teams` وأعضاؤها `maintenance_team_members` في CMMS، مع أسماء المستخدمين النشطين المسموح بإضافتهم إلى الفرق.
- أضيف `type=workTeams` إلى واجهة القوائم الحالية، بنفس رمز القراءة الحالي. لا تُعاد كلمات المرور أو بيانات الحسابات أو الصلاحيات.
- في PSCM: اختيار فريق أو عدة فرق ثم العمال المنفّذين لكل فريق، في المهمة الرئيسية والفرعية من المشاريع وList. من تفاصيل مهمة محفوظة في جانت يوجد زر «فرق العمل والعمال».
- تظل قائمة المسؤولين عن المهمة مستقلة. لا توريث تلقائي للفرق بين الأبناء والآباء.
- الفرق اختيارية للمهام. عند إضافة فريق، يلزم تحديد عامل واحد على الأقل.
- الاختيارات الجديدة أو المعدلة تُفحص من CMMS عند الحفظ؛ لا يقبل عاملًا من فريق آخر أو عضوًا غير نشط. تبقى الأسماء والمعرّفات المحفوظة قابلة للعرض إذا تعطّل الربط لاحقًا.
- تعديل الاسم أو التواريخ دون تغيير اختيارات العمال يحافظ على التعيين السابق، ولا يعتمد على توافر CMMS. حفظ جانت لا يستبدل فرق المهمة.

## ترتيب التفعيل

1. نشر تحديث CMMS. لا يحتاج تعديل قاعدة CMMS أو متغيرات جديدة.
2. تطبيق الترحيل `drizzle/0014_task_work_crews.sql` على قاعدة PSCM يدويًا وتسجيله بعد التحقق، وفق الخطوات أدناه.
3. نشر PSCM. يستخدم متغيري `CMMS_REFERENCE_API_URL` و`CMMS_REFERENCE_API_TOKEN` الموجودين.
4. على مشروع قيد التنفيذ: أنشئ مهمة، اختر فريقًا وعماله واحفظ، ثم افتحها مرة أخرى من المشاريع وList وجانت. جرّب تعديل التاريخ مع بقاء الفرق، ثم تغيير العمال.

## أوامر قاعدة PSCM اليدوية

نفّذ كل خطوة منفصلة وافحص نتيجتها. لم تُنفّذ هذه الأوامر على أي قاعدة حية أثناء التطوير.

### 1 — تحقق من آخر ترحيل والعمود

```sql
SELECT DATABASE() AS database_name, created_at, hash
FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1;
```

```sql
SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pm_tasks'
  AND COLUMN_NAME = 'work_crews';
```

### 2 — إذا كان العمود غير موجود

```sql
ALTER TABLE `pm_tasks` ADD `work_crews` JSON NULL;
```

هذه إضافة عمود اختياري فقط؛ لا تحذف أو تعيد كتابة السجلات السابقة.

### 3 — تحقق من الإضافة

```sql
SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pm_tasks'
  AND COLUMN_NAME = 'work_crews';
```

المتوقع: `work_crews / json / YES`.

### 4 — تسجيل الترحيل بعد نجاح التحقق

```sql
INSERT INTO `__drizzle_migrations` (`hash`, `created_at`)
SELECT 'e7d18c32d38959a6ba22fb73e837f2cc619b658c0a6e38e3d32fe3d63eec0aae', 1796902481493
FROM DUAL
WHERE EXISTS (
  SELECT 1 FROM `__drizzle_migrations`
  WHERE created_at = 1796731431974
    AND hash = 'f0dd200e45484af505cfdc0925bdefd32333e8d41fdb570f4ad5c14ee21f149e'
)
AND EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pm_tasks'
    AND COLUMN_NAME = 'work_crews' AND DATA_TYPE = 'json' AND IS_NULLABLE = 'YES'
)
AND NOT EXISTS (
  SELECT 1 FROM `__drizzle_migrations` WHERE created_at > 1796731431974
);
```

إذا كانت نتيجة الإدخال صفرًا، افحص سجل الترحيلات قبل تكراره أو تعديل أي أمر.

```sql
SELECT created_at, hash FROM __drizzle_migrations WHERE created_at = 1796902481493;
```
