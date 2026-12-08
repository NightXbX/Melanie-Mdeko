-- Plafond mensuel de l'IA relevé à 100 $ (environ 92 €) : un plafond plus bas déjà enregistré est remonté,
-- un plafond plus haut choisi à la main est gardé.
UPDATE settings
SET value = '10000'
WHERE key = 'ai_monthly_cap_cents'
  AND CAST(value AS INTEGER) < 10000;
