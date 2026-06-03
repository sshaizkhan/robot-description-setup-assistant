// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// Headless (offscreen) Qt tests for NavigationWidget — the left-hand navigation
// list used by the setup assistant. The widget wraps a QStandardItemModel and
// exposes setNavs / setEnabled / setSelected / isEnabled; these tests verify
// that model population, per-item enable state and selection behave correctly.
//
// NavigationWidget is plain Qt (QListView + QStandardItemModel) with no MoveIt
// dependency. navigation_widget.cpp is compiled directly into this test
// executable, so the test never links the setup-assistant application code.
//
// Requires a QApplication; the binary runs with QT_QPA_PLATFORM=offscreen
// (set in CMake) so no display server is needed.

#include <gtest/gtest.h>

#include <QApplication>
#include <QItemSelectionModel>
#include <QList>
#include <QString>

#include "robot_description_setup_assistant/navigation_widget.hpp"

using robot_description::setup_assistant::NavigationWidget;

namespace
{
QList<QString> sampleNavs()
{
  return QList<QString>{ "Start Screen", "Robot Selection", "Configuration" };
}
}  // namespace

TEST(NavigationWidget, SetNavsPopulatesModel)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());

  ASSERT_NE(w.model(), nullptr);
  EXPECT_EQ(w.model()->rowCount(), 3);
  EXPECT_EQ(w.model()->index(0, 0).data(Qt::DisplayRole).toString(), "Start Screen");
  EXPECT_EQ(w.model()->index(2, 0).data(Qt::DisplayRole).toString(), "Configuration");
}

TEST(NavigationWidget, ItemsStartDisabled)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());
  // setNavs creates items with NoItemFlags.
  EXPECT_FALSE(w.isEnabled(0));
  EXPECT_FALSE(w.isEnabled(1));
  EXPECT_FALSE(w.isEnabled(2));
}

TEST(NavigationWidget, SetEnabledTogglesItemFlag)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());

  w.setEnabled(1, true);
  EXPECT_TRUE(w.isEnabled(1));
  EXPECT_FALSE(w.isEnabled(0));  // others unaffected

  w.setEnabled(1, false);
  EXPECT_FALSE(w.isEnabled(1));
}

TEST(NavigationWidget, SetSelectedEnablesAndSelectsItem)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());

  w.setSelected(2);
  // setSelected enables the item first.
  EXPECT_TRUE(w.isEnabled(2));

  ASSERT_NE(w.selectionModel(), nullptr);
  QModelIndex idx = w.model()->index(2, 0);
  EXPECT_TRUE(w.selectionModel()->isSelected(idx));
}

TEST(NavigationWidget, SetSelectedReplacesPreviousSelection)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());

  w.setSelected(0);
  w.setSelected(2);

  EXPECT_FALSE(w.selectionModel()->isSelected(w.model()->index(0, 0)));
  EXPECT_TRUE(w.selectionModel()->isSelected(w.model()->index(2, 0)));
}

TEST(NavigationWidget, SetNavsReplacesPreviousEntries)
{
  NavigationWidget w;
  w.setNavs(sampleNavs());
  ASSERT_EQ(w.model()->rowCount(), 3);

  w.setNavs(QList<QString>{ "Only One" });
  EXPECT_EQ(w.model()->rowCount(), 1);
  EXPECT_EQ(w.model()->index(0, 0).data(Qt::DisplayRole).toString(), "Only One");
}

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  QApplication app(argc, argv);
  return RUN_ALL_TESTS();
}
