-- Add form field definitions for the built-in form builder / hosted forms
ALTER TABLE `forms`
  ADD COLUMN `fields` longtext DEFAULT NULL AFTER `success_message`;
