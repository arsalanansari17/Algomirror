"""Drop position_tags: manual per-stock strategy tags on Holdings are removed

Revision ID: 011_drop_position_tags
Revises: 010_add_privacy_mode
Create Date: 2026-12-17

Holdings strategy tags come from OpenAlgo's strategy book (app/utils/holding_tags.py,
fork endpoint /api/v1/pnl/attribution). The manual labels added by
009_add_position_tags, their popup and their routes are gone, so the table is too.
Downgrade recreates the empty table; the old labels are not restored.
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = '011_drop_position_tags'
down_revision = '010_add_privacy_mode'
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    if 'position_tags' not in sa.inspect(bind).get_table_names():
        return
    # Its index goes with it.
    op.drop_table('position_tags')


def downgrade():
    op.create_table(
        'position_tags',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('account_id', sa.Integer(), sa.ForeignKey('trading_accounts.id'), nullable=False),
        sa.Column('symbol', sa.String(length=50), nullable=False),
        sa.Column('strategy', sa.String(length=100), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), nullable=True),
        sa.UniqueConstraint('account_id', 'symbol', name='_account_symbol_tag_uc'),
    )
    with op.batch_alter_table('position_tags', schema=None) as batch_op:
        batch_op.create_index('ix_position_tags_account_id', ['account_id'])
