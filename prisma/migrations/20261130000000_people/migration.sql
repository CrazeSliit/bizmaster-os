-- M7 People & assets: a lost or damaged asset is written off only with approval (AST-02).
ALTER TYPE "ApprovalType" ADD VALUE IF NOT EXISTS 'asset_write_off';
